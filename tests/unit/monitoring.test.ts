import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiHandler } from "@/shared/application/http";
import { AppError } from "@/shared/domain/errors";
import { internalAccess } from "@/shared/infrastructure/internal-auth";
import { logger, setLogService } from "@/shared/infrastructure/logger";
import { getMetrics, rateLimitRuleName, Registry } from "@/shared/infrastructure/metrics";
import { renderOperationalMetrics } from "@/shared/infrastructure/metrics-exposition";
import { checkReadiness } from "@/shared/infrastructure/ops-status";
import { currentRequestId, runWithRequestContext } from "@/shared/infrastructure/request-context";

const root = resolve(import.meta.dirname, "../..");

/** Linhas de amostra (sem comentários) de uma exposição Prometheus. */
function samples(text: string): string[] {
  return text.split("\n").filter((l) => l && !l.startsWith("#"));
}

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const push = (line: unknown) => lines.push(JSON.parse(String(line)) as Record<string, unknown>);
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
  return lines;
}

const SNAPSHOT_ROW = {
  outboxPending: 3,
  outboxOldestAgeSeconds: 42.42,
  outboxDead: 1,
  webhooksFailed: 2,
  webhooksStuck: 0,
  refundsFailed: 1,
  refundsStuck: 0,
  reservationsOverdue: 4,
  emailsOverdue: 2,
  emailsFailed: 1,
};

function fakeDb(opts: { down?: boolean; row?: Record<string, number> } = {}): PrismaClient {
  return {
    $queryRaw: async (strings: TemplateStringsArray) => {
      if (opts.down) throw new Error("connection refused");
      return strings.join("").includes("SELECT 1") ? [{ "?column?": 1 }] : [opts.row ?? SNAPSHOT_ROW];
    },
  } as unknown as PrismaClient;
}

function fakeRedis(opts: { down?: boolean; heartbeatAgeMs?: number | null } = {}): Redis {
  const now = Date.now();
  const fake = {
    ping: async () => {
      if (opts.down) throw new Error("ECONNREFUSED");
      return "PONG";
    },
    get: async () =>
      opts.heartbeatAgeMs === null || opts.heartbeatAgeMs === undefined
        ? null
        : JSON.stringify({ ts: now - opts.heartbeatAgeMs, startedAt: now - 3_600_000 }),
    hgetall: async () => ({ published: "10", publish_failures: "2" }),
    set: async () => "OK" as const,
    hincrby: async () => 1,
  };
  return fake as unknown as Redis;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setLogService("app");
});

describe("métricas (formato Prometheus)", () => {
  it("contador com etiquetas escapadas e histograma com buckets cumulativos", () => {
    const r = new Registry();
    const c = r.counter("t_total", "Um\ncontador", ["route"]);
    c.inc({ route: 'a"b\\c' });
    c.inc({ route: 'a"b\\c' }, 2);
    c.inc({ route: "x" }, -5); // ignorado: contadores só sobem
    const h = r.histogram("t_seconds", "Latência", ["k"], [0.1, 0.5]);
    h.observe({ k: "v" }, 0.05);
    h.observe({ k: "v" }, 0.3);
    h.observe({ k: "v" }, 2);
    const text = r.render();
    expect(text).toContain("# HELP t_total Um\\ncontador");
    expect(text).toContain("# TYPE t_total counter");
    expect(text).toContain('t_total{route="a\\"b\\\\c"} 3');
    expect(text).not.toContain('route="x"');
    expect(text).toContain('t_seconds_bucket{k="v",le="0.1"} 1');
    expect(text).toContain('t_seconds_bucket{k="v",le="0.5"} 2');
    expect(text).toContain('t_seconds_bucket{k="v",le="+Inf"} 3');
    expect(text).toContain('t_seconds_sum{k="v"} 2.35');
    expect(text).toContain('t_seconds_count{k="v"} 3');
    expect(text.endsWith("\n")).toBe(true);
  });

  it("recusa nomes inválidos e reutiliza a mesma métrica", () => {
    const r = new Registry();
    expect(() => r.counter("tem espaço", "x")).toThrow();
    expect(() => r.counter("ok_total", "x", ["le"])).toThrow();
    expect(r.counter("ok_total", "x")).toBe(r.counter("ok_total", "x"));
    expect(() => r.gauge("ok_total", "x")).toThrow();
  });

  it("regras de rate limiting sem identificadores (cardinalidade fechada)", () => {
    expect(rateLimitRuleName("login:email:alguem@exemplo.test")).toBe("login:email");
    expect(rateLimitRuleName("checkin:user:9f1c2a4e-0000-4000-8000-000000000000")).toBe("checkin:user");
    expect(rateLimitRuleName("shift:device-user:d1:u1")).toBe("shift:device-user");
    expect(rateLimitRuleName("Estranho:Chave")).toBe("other");
  });

  it("exposição inclui estado da BD, do Redis e do worker", async () => {
    const text = await renderOperationalMetrics({ db: fakeDb(), redis: fakeRedis({ heartbeatAgeMs: 5_000 }) });
    const lines = samples(text);
    expect(lines).toContain('vn_dependency_up{dependency="postgres"} 1');
    expect(lines).toContain('vn_dependency_up{dependency="redis"} 1');
    expect(lines).toContain("vn_outbox_pending_events 3");
    expect(lines).toContain("vn_outbox_oldest_pending_age_seconds 42.4");
    expect(lines).toContain("vn_outbox_dead_events 1");
    expect(lines).toContain("vn_webhook_events_failed 2");
    expect(lines).toContain("vn_refunds_failed 1");
    expect(lines).toContain("vn_reservations_overdue 4");
    expect(lines).toContain("vn_emails_pending_overdue 2");
    expect(lines).toContain("vn_emails_failed 1");
    expect(lines).toContain("vn_worker_up 1");
    expect(lines).toContain("vn_worker_published_total 10");
    expect(lines).toContain("vn_worker_publish_failures_total 2");
    expect(lines.some((l) => l.startsWith("process_resident_memory_bytes "))).toBe(true);
  });

  it("com o PostgreSQL e o Redis em baixo, as séries deles desaparecem e o up passa a 0", async () => {
    const text = await renderOperationalMetrics({ db: fakeDb({ down: true }), redis: fakeRedis({ down: true }) });
    const lines = samples(text);
    expect(lines).toContain('vn_dependency_up{dependency="postgres"} 0');
    expect(lines).toContain('vn_dependency_up{dependency="redis"} 0');
    expect(text).not.toContain("vn_outbox_pending_events");
    expect(text).not.toContain("vn_worker_up");
  });

  it("todas as métricas usadas nas regras de alerta existem", async () => {
    const exposed = new Set(
      samples(await renderOperationalMetrics({ db: fakeDb(), redis: fakeRedis({ heartbeatAgeMs: 1_000 }) })).map(
        (l) => l.split(/[{ ]/)[0].replace(/_(bucket|sum|count)$/, ""),
      ),
    );
    for (const name of getMetrics().registry.names()) exposed.add(name);
    // Métricas escritas pelo backup (textfile collector) e pelo próprio Prometheus/node-exporter.
    const backup = readFileSync(resolve(root, "scripts/backup.sh"), "utf8");
    for (const m of backup.matchAll(/^\s*echo "(vn_[a-z_]+) /gm)) exposed.add(m[1]);
    const external = /^(up|node_[a-z_]+)$/;

    const rules = readFileSync(resolve(root, "deploy/monitoring/alerts.yml"), "utf8");
    const exprs = [...rules.matchAll(/expr: (\|\n(?:\s{10,}.*\n)+|.*)/g)].map((m) => m[1]);
    expect(exprs.length).toBeGreaterThan(15);
    const used = new Set<string>();
    for (const expr of exprs) {
      for (const m of expr.matchAll(/\b(vn_[a-z0-9_]+|nodejs_[a-z0-9_]+|process_[a-z0-9_]+|node_[a-z0-9_]+|up)\b/g)) {
        used.add(m[1].replace(/_(bucket|sum|count)$/, ""));
      }
    }
    const missing = [...used].filter((n) => !exposed.has(n) && !external.test(n));
    expect(missing).toEqual([]);
  });
});

describe("readiness", () => {
  it("tudo bem → ok/200", async () => {
    const r = await checkReadiness({ db: fakeDb(), redis: fakeRedis({ heartbeatAgeMs: 5_000 }) });
    expect(r.status).toBe("ok");
    expect(r.httpStatus).toBe(200);
    expect(r.checks.worker).toEqual({ ok: true, heartbeatAgeSeconds: 5 });
    expect(r.checks.outbox).toEqual({ ok: true, pending: 3, oldestAgeSeconds: 42.4 });
  });

  it("PostgreSQL em baixo → unavailable/503", async () => {
    const r = await checkReadiness({ db: fakeDb({ down: true }), redis: fakeRedis({ heartbeatAgeMs: 1_000 }) });
    expect(r.status).toBe("unavailable");
    expect(r.httpStatus).toBe(503);
    expect(r.checks.database.ok).toBe(false);
    expect(r.checks.outbox.ok).toBe(false);
  });

  it("Redis em baixo → degraded/200 e worker desconhecido", async () => {
    const r = await checkReadiness({ db: fakeDb(), redis: fakeRedis({ down: true }) });
    expect(r.status).toBe("degraded");
    expect(r.httpStatus).toBe(200);
    expect(r.checks.worker).toEqual({ ok: false, heartbeatAgeSeconds: null });
  });

  it("worker sem heartbeat recente → degraded", async () => {
    const r = await checkReadiness({ db: fakeDb(), redis: fakeRedis({ heartbeatAgeMs: 90_000 }) });
    expect(r.status).toBe("degraded");
    expect(r.checks.worker.ok).toBe(false);
  });

  it("outbox atrasada (evento mais antigo > 120 s) → degraded", async () => {
    const r = await checkReadiness({
      db: fakeDb({ row: { ...SNAPSHOT_ROW, outboxOldestAgeSeconds: 300 } }),
      redis: fakeRedis({ heartbeatAgeMs: 1_000 }),
    });
    expect(r.status).toBe("degraded");
    expect(r.checks.outbox.ok).toBe(false);
  });
});

describe("acesso interno (MONITORING_TOKEN)", () => {
  const token = "t".repeat(40);
  const h = (auth?: string) => new Headers(auth ? { authorization: auth } : {});

  it("sem token configurado (ou curto demais) → desligado", () => {
    vi.stubEnv("MONITORING_TOKEN", "");
    expect(internalAccess(h(`Bearer ${token}`))).toBe("disabled");
    vi.stubEnv("MONITORING_TOKEN", "curto");
    expect(internalAccess(h("Bearer curto"))).toBe("disabled");
  });

  it("exige Bearer com o token exato", () => {
    vi.stubEnv("MONITORING_TOKEN", token);
    expect(internalAccess(h())).toBe("denied");
    expect(internalAccess(h(`Basic ${token}`))).toBe("denied");
    expect(internalAccess(h(`Bearer ${token}x`))).toBe("denied");
    expect(internalAccess(h(`Bearer ${token}`))).toBe("granted");
    expect(internalAccess(h(`bearer ${token}`))).toBe("granted");
  });
});

describe("logs correlacionados", () => {
  it("dentro de um contexto, cada linha leva o requestId; fora dele não", () => {
    const lines = captureLogs();
    runWithRequestContext({ requestId: "req-abc-12345" }, () => {
      logger.info("dentro", { password: "segredo", email: "ana@exemplo.test" });
    });
    logger.info("fora");
    expect(lines[0]).toMatchObject({ msg: "dentro", service: "app", requestId: "req-abc-12345", password: "[REDACTED]", email: "a***@exemplo.test" });
    expect(lines[1]).not.toHaveProperty("requestId");
  });

  it("o contexto sobrevive a await e o serviço é configurável", async () => {
    const lines = captureLogs();
    setLogService("worker");
    await runWithRequestContext({ requestId: "req-async-1" }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      expect(currentRequestId()).toBe("req-async-1");
      logger.warn("depois");
    });
    expect(lines[0]).toMatchObject({ service: "worker", requestId: "req-async-1", level: "warn" });
  });

  it("apiHandler: reaproveita o X-Request-Id, devolve-o, regista-o nos logs e conta o pedido", async () => {
    const lines = captureLogs();
    vi.stubEnv("LOG_LEVEL", "debug");
    const before = getMetrics().httpRequests.render();
    const handler = apiHandler("teste.falha", async () => {
      logger.info("dentro.do.handler");
      throw new AppError("UNAVAILABLE", "Indisponível");
    });
    const res = await handler(new Request("http://x/api", { method: "POST", headers: { "x-request-id": "nginx-req-0001" } }), {});
    expect(res.status).toBe(503);
    expect(res.headers.get("x-request-id")).toBe("nginx-req-0001");
    expect(await res.json()).toMatchObject({ requestId: "nginx-req-0001", error: { code: "UNAVAILABLE" } });
    expect(lines.filter((l) => l.requestId === "nginx-req-0001").map((l) => l.msg)).toEqual([
      "dentro.do.handler",
      "teste.falha.failed",
      "teste.falha.done",
    ]);
    const after = getMetrics().httpRequests.render();
    expect(before).not.toContain('route="teste.falha"');
    expect(after).toContain('vn_http_requests_total{route="teste.falha",method="POST",status="503"} 1');
  });

  it("apiHandler: X-Request-Id inválido é substituído por um UUID", async () => {
    captureLogs();
    const handler = apiHandler("teste.ok", async () => new Response("ok"));
    const res = await handler(new Request("http://x/api", { headers: { "x-request-id": "mau id com espaços" } }), {});
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});
