import type { Redis } from "ioredis";

/**
 * Heartbeat e contadores do worker da outbox, guardados no Redis (ADR-0015).
 *
 * O worker é um processo à parte (ADR-0006): a app lê aqui o seu estado para a readiness e para
 * as métricas, sem o Prometheus ter de chegar a um segundo endpoint. Se o Redis estiver em baixo,
 * o estado do worker fica "desconhecido" — o atraso da outbox (lido do PostgreSQL) continua a
 * denunciar um worker parado.
 */
export const WORKER_KEYS = {
  heartbeat: "vn:worker:outbox:heartbeat",
  stats: "vn:worker:outbox:stats",
} as const;

export type WorkerKeys = { heartbeat: string; stats: string };

/** O worker escreve a cada 10 s; acima disto considera-se parado. */
export const WORKER_HEARTBEAT_STALE_SECONDS = 60;
/** TTL da chave: sem worker há mais de 5 min, a chave desaparece. */
const HEARTBEAT_TTL_SECONDS = 300;

export interface WorkerHeartbeat {
  /** Epoch em milissegundos. */
  ts: number;
  startedAt: number;
}

export type WorkerStatName =
  | "published"
  | "publish_failures"
  | "abandoned"
  | "cycle_failures"
  | "reservations_released"
  | "subscriptions_renewed"
  | "subscription_renewal_failures"
  | "subscriptions_ended"
  | "emails_sent"
  | "email_send_failures"
  | "emails_failed";

export interface WorkerStatus {
  heartbeat: WorkerHeartbeat | null;
  stats: Partial<Record<WorkerStatName, number>>;
}

type RedisLike = Pick<Redis, "set" | "get" | "hincrby" | "hgetall">;

export async function writeWorkerHeartbeat(
  redis: RedisLike,
  heartbeat: WorkerHeartbeat,
  keys: WorkerKeys = WORKER_KEYS,
): Promise<void> {
  await redis.set(keys.heartbeat, JSON.stringify(heartbeat), "EX", HEARTBEAT_TTL_SECONDS);
}

export async function incrementWorkerStats(
  redis: RedisLike,
  deltas: Partial<Record<WorkerStatName, number>>,
  keys: WorkerKeys = WORKER_KEYS,
): Promise<void> {
  for (const [name, by] of Object.entries(deltas)) {
    if (by && by > 0) await redis.hincrby(keys.stats, name, by);
  }
}

export async function readWorkerStatus(redis: RedisLike, keys: WorkerKeys = WORKER_KEYS): Promise<WorkerStatus> {
  const [raw, rawStats] = await Promise.all([redis.get(keys.heartbeat), redis.hgetall(keys.stats)]);
  let heartbeat: WorkerHeartbeat | null = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<WorkerHeartbeat>;
      if (typeof parsed.ts === "number" && typeof parsed.startedAt === "number") {
        heartbeat = { ts: parsed.ts, startedAt: parsed.startedAt };
      }
    } catch {
      heartbeat = null;
    }
  }
  const stats: WorkerStatus["stats"] = {};
  for (const [k, v] of Object.entries(rawStats ?? {})) {
    const n = Number(v);
    if (Number.isFinite(n)) stats[k as WorkerStatName] = n;
  }
  return { heartbeat, stats };
}

/** Idade do heartbeat em segundos, ou `null` se não houver heartbeat. */
export function heartbeatAgeSeconds(heartbeat: WorkerHeartbeat | null, now = Date.now()): number | null {
  if (!heartbeat) return null;
  return Math.max(0, Math.round((now - heartbeat.ts) / 100) / 10);
}
