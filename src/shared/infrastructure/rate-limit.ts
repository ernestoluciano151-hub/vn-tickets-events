import { AppError } from "@/shared/domain/errors";
import { logger } from "./logger";
import { getMetrics, rateLimitRuleName } from "./metrics";
import { getRedis } from "./redis";

/**
 * Rate limiting de janela fixa em Redis. Se o Redis estiver indisponível, recorre a um
 * contador em memória por processo (degradação documentada: com uma única instância
 * da aplicação — ADR-0006 — o comportamento mantém-se equivalente).
 */
export interface RateLimitRule {
  key: string;
  limit: number;
  windowSeconds: number;
}

const memory = new Map<string, { count: number; resetAt: number }>();

function memoryHit(key: string, windowSeconds: number): number {
  const now = Date.now();
  const entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    if (memory.size > 50_000) {
      for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
    }
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

async function hit(rule: RateLimitRule): Promise<number> {
  const key = `rl:${rule.key}`;
  try {
    const redis = getRedis();
    const result = await redis.multi().incr(key).expire(key, rule.windowSeconds, "NX").exec();
    const count = result?.[0]?.[1];
    if (typeof count !== "number") throw new Error("Resposta inesperada do Redis");
    return count;
  } catch (error) {
    logger.warn("rate_limit.redis_unavailable_fallback_memory", { error });
    getMetrics().rateLimitFallback.inc();
    return memoryHit(key, rule.windowSeconds);
  }
}

/** Lança RATE_LIMITED se qualquer regra exceder o limite. */
export async function enforceRateLimit(...rules: RateLimitRule[]): Promise<void> {
  for (const rule of rules) {
    const count = await hit(rule);
    if (count > rule.limit) {
      getMetrics().rateLimited.inc({ rule: rateLimitRuleName(rule.key) });
      throw new AppError("RATE_LIMITED", "Demasiados pedidos. Aguarde alguns instantes e tente novamente.");
    }
  }
}
