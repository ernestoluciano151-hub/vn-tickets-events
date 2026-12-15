import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as metricsRoute } from "@/app/api/internal/metrics/route";
import { GET as readyRoute } from "@/app/api/health/ready/route";
import { POST as webhookRoute } from "@/app/api/webhooks/payments/[provider]/route";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { checkReadiness, readOperationalSnapshot } from "@/shared/infrastructure/ops-status";
import { OUTBOX_MAX_ATTEMPTS, publishOutboxBatch } from "@/shared/infrastructure/outbox-publisher";
import {
  incrementWorkerStats,
  readWorkerStatus,
  writeWorkerHeartbeat,
} from "@/shared/infrastructure/worker-status";
import {
  checkoutDeps,
  checkoutInput,
  createOrgWithUser,
  createPublishedEvent,
  db,
  resetDb,
  WEBHOOK_SECRET,
} from "../support/factories";

const TOKEN = "m".repeat(48);
const redis = new Redis(process.env.REDIS_URL ?? "", { maxRetriesPerRequest: 1 });
// Chaves próprias por execução: nunca tocam no heartbeat de um worker real no mesmo Redis.
const keys = { heartbeat: `vn:test:${randomUUID()}:hb`, stats: `vn:test:${randomUUID()}:stats` };

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const push = (line: unknown) => {
    try {
      lines.push(JSON.parse(String(line)) as Record<string, unknown>);
    } catch {
      /* linhas que não são do logger */
    }
  };
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
  return lines;
}

beforeEach(resetDb);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await redis.del(keys.heartbeat, keys.stats);
  redis.disconnect();
  await db.$disconnect();
});

describe("estado operacional (PostgreSQL real)", () => {
  it("conta outbox pendente/morta, webhooks falhados e reservas por libertar", async () => {
    const old = new Date(Date.now() - 10 * 60_000);
    await db.outboxEvent.createMany({
      data: [
        { topic: "t.pendente", payload: {}, createdAt: old },
        { topic: "t.pendente", payload: {} },
        { topic: "t.morto", payload: {}, attempts: OUTBOX_MAX_ATTEMPTS },
        { topic: "t.publicado", payload: {}, publishedAt: new Date() },
      ],
    });
    await db.webhookEvent.create({
      data: { provider: "MOCK", externalEventId: `evt_${randomUUID()}`, type: "payment.succeeded", payload: {}, status: "FAILED" },
    });
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const { orderId } = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    await db.order.update({ where: { id: orderId }, data: { reservationExpiresAt: old } });

    const snap = await readOperationalSnapshot(db);
    expect(snap.outboxPending).toBe(2);
    expect(snap.outboxOldestAgeSeconds).toBeGreaterThanOrEqual(599);
    expect(snap.outboxDead).toBe(1);
    expect(snap.webhooksFailed).toBe(1);
    expect(snap.reservationsOverdue).toBe(1);
    expect(snap.refundsFailed).toBe(0);
  });
});

describe("readiness com dependências reais", () => {
  it("PostgreSQL e Redis acessíveis, worker com heartbeat → ok", async () => {
    await writeWorkerHeartbeat(redis, { ts: Date.now(), startedAt: Date.now() - 60_000 }, keys);
    const r = await checkReadiness({ db, redis, workerKeys: keys });
    expect(r).toMatchObject({ status: "ok", httpStatus: 200 });
    expect(r.checks.worker.ok).toBe(true);
  });

  it("Redis em baixo → degraded, mas 200", async () => {
    const down = new Redis("redis://127.0.0.1:1", { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
    down.on("error", () => {});
    const r = await checkReadiness({ db, redis: down, workerKeys: keys });
    down.disconnect();
    expect(r.status).toBe("degraded");
    expect(r.httpStatus).toBe(200);
    expect(r.checks.redis.ok).toBe(false);
    expect(r.checks.database.ok).toBe(true);
  });

  it("PostgreSQL em baixo → unavailable/503", async () => {
    const down = new PrismaClient({ datasourceUrl: "postgresql://ninguem:x@127.0.0.1:1/nada_test?connect_timeout=1" });
    const r = await checkReadiness({ db: down, redis, workerKeys: keys });
    await down.$disconnect();
    expect(r).toMatchObject({ status: "unavailable", httpStatus: 503 });
  });

  it("rota pública só mostra o estado; detalhe exige o token", async () => {
    vi.stubEnv("MONITORING_TOKEN", TOKEN);
    const pub = await readyRoute(new Request("http://x/api/health/ready"));
    const pubBody = (await pub.json()) as Record<string, unknown>;
    expect(Object.keys(pubBody)).toEqual(["status"]);
    expect(pub.headers.get("cache-control")).toBe("no-store");

    const internal = await readyRoute(new Request("http://x/api/health/ready", { headers: { authorization: `Bearer ${TOKEN}` } }));
    const body = (await internal.json()) as { checks: Record<string, unknown> };
    expect(Object.keys(body.checks).sort()).toEqual(["database", "outbox", "redis", "worker"]);
    expect(JSON.stringify(body)).not.toMatch(/postgres(ql)?:\/\/|redis:\/\/|password/i);
  });
});

describe("endpoint de métricas", () => {
  it("desligado sem token configurado; 401 sem/com token errado; 200 com o token", async () => {
    vi.stubEnv("MONITORING_TOKEN", "");
    expect((await metricsRoute(new Request("http://x/api/internal/metrics"))).status).toBe(404);

    vi.stubEnv("MONITORING_TOKEN", TOKEN);
    const anon = await metricsRoute(new Request("http://x/api/internal/metrics"));
    expect(anon.status).toBe(401);
    expect(await anon.text()).toBe("");
    const wrong = await metricsRoute(new Request("http://x", { headers: { authorization: `Bearer ${"x".repeat(48)}` } }));
    expect(wrong.status).toBe(401);

    await db.outboxEvent.create({ data: { topic: "t.pendente", payload: {} } });
    const ok = await metricsRoute(new Request("http://x", { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/plain; version=0.0.4");
    const text = await ok.text();
    expect(text).toContain('vn_dependency_up{dependency="postgres"} 1');
    expect(text).toContain("vn_outbox_pending_events 1");
    expect(text).toContain("# TYPE vn_checkin_validation_duration_seconds histogram");
  });
});

describe("correlação ponta a ponta: pedido → outbox → worker", () => {
  it("o requestId do webhook chega à outbox, ao envelope publicado e aos logs do worker", async () => {
    vi.stubEnv("MOCK_PAYMENT_WEBHOOK_SECRET", WEBHOOK_SECRET);
    vi.stubEnv("LOG_LEVEL", "debug");
    const logs = captureLogs();
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const { orderId } = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId } });
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    hook.headers.set("x-request-id", "corr-e2e-0001");

    const res = await webhookRoute(
      new Request("http://x/api/webhooks/payments/mock", { method: "POST", body: hook.rawBody, headers: hook.headers }),
      { params: Promise.resolve({ provider: "mock" }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("corr-e2e-0001");
    expect(logs.find((l) => l.msg === "webhook.processed")).toMatchObject({ requestId: "corr-e2e-0001" });

    const outbox = await db.outboxEvent.findFirstOrThrow({ where: { topic: "order.paid", organizationId: ctx.organizationId } });
    expect(outbox.payload).toMatchObject({ _requestId: "corr-e2e-0001" });

    // "Worker": publica o lote e o subscritor recebe o envelope com o requestId fora do payload.
    const sub = new Redis(process.env.REDIS_URL ?? "");
    const received = new Promise<Record<string, unknown>>((resolve) => {
      sub.on("message", (_c: string, m: string) => resolve(JSON.parse(m) as Record<string, unknown>));
    });
    await sub.subscribe(`vn:events:${ctx.organizationId}`);
    const result = await publishOutboxBatch(db, redis);
    const envelope = await received;
    sub.disconnect();

    expect(result.published).toBeGreaterThanOrEqual(1);
    expect(envelope).toMatchObject({ topic: "order.paid", requestId: "corr-e2e-0001" });
    expect(envelope.payload).not.toHaveProperty("_requestId");
    expect(logs.find((l) => l.msg === "outbox.event_published" && l.topic === "order.paid")).toMatchObject({
      requestId: "corr-e2e-0001",
    });
  });

  it("heartbeat e contadores do worker no Redis", async () => {
    const now = Date.now();
    await writeWorkerHeartbeat(redis, { ts: now, startedAt: now - 1000 }, keys);
    await incrementWorkerStats(redis, { published: 3, publish_failures: 0 }, keys);
    await incrementWorkerStats(redis, { published: 2 }, keys);
    const status = await readWorkerStatus(redis, keys);
    expect(status.heartbeat).toEqual({ ts: now, startedAt: now - 1000 });
    expect(status.stats.published).toBe(5);
    expect(status.stats.publish_failures).toBeUndefined();
    expect(await redis.ttl(keys.heartbeat)).toBeGreaterThan(0);
  });
});
