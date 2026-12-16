import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { OUTBOX_MAX_ATTEMPTS } from "./outbox-publisher";
import {
  heartbeatAgeSeconds,
  readWorkerStatus,
  WORKER_HEARTBEAT_STALE_SECONDS,
  WORKER_KEYS,
  type WorkerKeys,
  type WorkerStatus,
} from "./worker-status";

/**
 * Estado operacional: readiness (dependências, worker, outbox) e contagens lidas do PostgreSQL
 * para as métricas (ADR-0015). Tudo com timeouts curtos — uma sonda nunca pode prender a app.
 */

/** Acima disto, o evento mais antigo por publicar marca a readiness como degradada. */
export const OUTBOX_LAG_DEGRADED_SECONDS = 120;
/** Reembolso em PROCESSING sem confirmação do provider há mais do que isto conta como parado. */
export const REFUND_STUCK_MINUTES = 30;
/** Reserva expirada há mais do que isto e ainda por libertar: o varrimento do worker atrasou. */
export const RESERVATION_OVERDUE_MINUTES = 5;
/** Webhook gravado mas não processado há mais do que isto. */
export const WEBHOOK_STUCK_MINUTES = 5;
/** Email PENDING há mais do que isto conta como atrasado (ADR-0018). */
export const EMAIL_OVERDUE_MINUTES = 15;

export interface Probe {
  ok: boolean;
  ms: number;
}

export async function probe(fn: () => Promise<unknown>, timeoutMs = 1500): Promise<Probe> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - started) };
  } finally {
    clearTimeout(timer);
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface OperationalSnapshot {
  outboxPending: number;
  /** Idade do evento mais antigo por publicar (0 se não houver). */
  outboxOldestAgeSeconds: number;
  /** Eventos que esgotaram as tentativas (não voltam a ser publicados sozinhos). */
  outboxDead: number;
  webhooksFailed: number;
  webhooksStuck: number;
  refundsFailed: number;
  refundsStuck: number;
  reservationsOverdue: number;
  emailsOverdue: number;
  emailsFailed: number;
}

/** Uma só ida à BD; cada subconsulta usa um índice existente (outbox, webhooks, orders). */
export async function readOperationalSnapshot(db: PrismaClient, timeoutMs = 2000): Promise<OperationalSnapshot> {
  const rows = await withTimeout(
    db.$queryRaw<Array<Record<keyof OperationalSnapshot, number | null>>>`
      SELECT
        (SELECT count(*)::int FROM outbox_events
          WHERE published_at IS NULL AND attempts < ${OUTBOX_MAX_ATTEMPTS}::int) AS "outboxPending",
        (SELECT COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at))), 0)::float8 FROM outbox_events
          WHERE published_at IS NULL AND attempts < ${OUTBOX_MAX_ATTEMPTS}::int) AS "outboxOldestAgeSeconds",
        (SELECT count(*)::int FROM outbox_events
          WHERE published_at IS NULL AND attempts >= ${OUTBOX_MAX_ATTEMPTS}::int) AS "outboxDead",
        (SELECT count(*)::int FROM webhook_events WHERE status = 'FAILED') AS "webhooksFailed",
        (SELECT count(*)::int FROM webhook_events
          WHERE status = 'RECEIVED' AND received_at < now() - make_interval(mins => ${WEBHOOK_STUCK_MINUTES}::int)) AS "webhooksStuck",
        (SELECT count(*)::int FROM refunds WHERE status = 'FAILED') AS "refundsFailed",
        (SELECT count(*)::int FROM refunds
          WHERE status = 'PROCESSING' AND updated_at < now() - make_interval(mins => ${REFUND_STUCK_MINUTES}::int)) AS "refundsStuck",
        (SELECT count(*)::int FROM orders
          WHERE status = 'PENDING_PAYMENT'
            AND reservation_expires_at < now() - make_interval(mins => ${RESERVATION_OVERDUE_MINUTES}::int)) AS "reservationsOverdue",
        (SELECT count(*)::int FROM email_messages
          WHERE status = 'PENDING' AND created_at < now() - make_interval(mins => ${EMAIL_OVERDUE_MINUTES}::int)) AS "emailsOverdue",
        (SELECT count(*)::int FROM email_messages WHERE status = 'FAILED') AS "emailsFailed"
    `,
    timeoutMs,
  );
  const row = rows[0];
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    outboxPending: num(row?.outboxPending),
    outboxOldestAgeSeconds: Math.round(num(row?.outboxOldestAgeSeconds) * 10) / 10,
    outboxDead: num(row?.outboxDead),
    webhooksFailed: num(row?.webhooksFailed),
    webhooksStuck: num(row?.webhooksStuck),
    refundsFailed: num(row?.refundsFailed),
    refundsStuck: num(row?.refundsStuck),
    reservationsOverdue: num(row?.reservationsOverdue),
    emailsOverdue: num(row?.emailsOverdue),
    emailsFailed: num(row?.emailsFailed),
  };
}

export type ReadinessStatus = "ok" | "degraded" | "unavailable";

export interface ReadinessReport {
  status: ReadinessStatus;
  httpStatus: 200 | 503;
  checks: {
    database: Probe;
    redis: Probe;
    worker: { ok: boolean; heartbeatAgeSeconds: number | null };
    outbox: { ok: boolean; pending: number | null; oldestAgeSeconds: number | null };
  };
}

export interface ReadinessDeps {
  db: PrismaClient;
  redis: Pick<Redis, "ping" | "set" | "get" | "hincrby" | "hgetall">;
  workerKeys?: WorkerKeys;
  now?: () => number;
}

/**
 * Readiness da app:
 * - PostgreSQL em baixo → `unavailable` (503): sem BD a app não serve nada útil.
 * - Redis em baixo, worker sem heartbeat ou outbox atrasada → `degraded` (200): a app continua
 *   a vender e a validar bilhetes; o tempo real e o rate limiting partilhado ficam afetados.
 */
export async function checkReadiness(deps: ReadinessDeps): Promise<ReadinessReport> {
  const now = deps.now ?? Date.now;
  let snapshot: OperationalSnapshot | null = null;
  let worker: WorkerStatus | null = null;
  const [database, , redis] = await Promise.all([
    probe(() => deps.db.$queryRaw`SELECT 1`),
    // A contagem da outbox é à parte: se for lenta, a outbox fica "não ok" sem tornar a BD indisponível.
    probe(async () => {
      snapshot = await readOperationalSnapshot(deps.db, 1500);
    }),
    probe(async () => {
      await deps.redis.ping();
      worker = await readWorkerStatus(deps.redis, deps.workerKeys ?? WORKER_KEYS);
    }),
  ]);
  const snap = snapshot as OperationalSnapshot | null;
  const workerStatus = worker as WorkerStatus | null;
  const age = heartbeatAgeSeconds(workerStatus?.heartbeat ?? null, now());
  const workerOk = age !== null && age <= WORKER_HEARTBEAT_STALE_SECONDS;
  const outboxOk = !!snap && snap.outboxOldestAgeSeconds <= OUTBOX_LAG_DEGRADED_SECONDS;

  const status: ReadinessStatus = !database.ok ? "unavailable" : redis.ok && workerOk && outboxOk ? "ok" : "degraded";
  return {
    status,
    httpStatus: database.ok ? 200 : 503,
    checks: {
      database,
      redis,
      worker: { ok: workerOk, heartbeatAgeSeconds: age },
      outbox: { ok: outboxOk, pending: snap?.outboxPending ?? null, oldestAgeSeconds: snap?.outboxOldestAgeSeconds ?? null },
    },
  };
}
