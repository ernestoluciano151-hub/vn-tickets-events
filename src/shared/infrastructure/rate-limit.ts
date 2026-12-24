import { AppError } from "@/shared/domain/errors";
import { logger } from "./logger";
import { countRateLimited, getMetrics } from "./metrics";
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

interface Hit {
  count: number;
  /** Desfaz esta contagem (nunca cria a chave nem a deixa sem validade). */
  undo: () => Promise<void>;
}

const UNDO_SCRIPT = "if redis.call('EXISTS', KEYS[1]) == 1 then return redis.call('DECR', KEYS[1]) end return 0";

async function hit(rule: RateLimitRule): Promise<Hit> {
  const key = `rl:${rule.key}`;
  try {
    const redis = getRedis();
    const result = await redis.multi().incr(key).expire(key, rule.windowSeconds, "NX").exec();
    const count = result?.[0]?.[1];
    if (typeof count !== "number") throw new Error("Resposta inesperada do Redis");
    return {
      count,
      undo: async () => {
        try {
          await redis.eval(UNDO_SCRIPT, 1, key);
        } catch (error) {
          // Fica contada a mais até ao fim da janela: erra para o lado seguro.
          logger.warn("rate_limit.undo_failed", { error });
        }
      },
    };
  } catch (error) {
    logger.warn("rate_limit.redis_unavailable_fallback_memory", { error });
    getMetrics().rateLimitFallback.inc();
    return {
      count: memoryHit(key, rule.windowSeconds),
      undo: async () => {
        const entry = memory.get(key);
        if (entry && entry.count > 0) entry.count -= 1;
      },
    };
  }
}

/** Lança RATE_LIMITED se qualquer regra exceder o limite. */
export async function enforceRateLimit(...rules: RateLimitRule[]): Promise<void> {
  for (const rule of rules) {
    const { count } = await hit(rule);
    if (count > rule.limit) throw refused(rule);
  }
}

function refused(rule: RateLimitRule): AppError {
  countRateLimited(rule.key);
  return new AppError("RATE_LIMITED", "Demasiados pedidos. Aguarde alguns instantes e tente novamente.");
}

/**
 * Limite de tentativas FALHADAS: só fica contada a execução de `run` que termine num erro para o qual
 * `isFailure` é verdadeiro. Conta antes de executar e devolve depois, para que pedidos em paralelo não
 * passem todos antes da primeira contagem. `refusal` substitui a mensagem de recusa.
 */
export async function limitFailures<T>(
  rules: RateLimitRule[],
  isFailure: (error: unknown) => boolean,
  run: () => Promise<T>,
  refusal?: () => AppError,
): Promise<T> {
  const hits: Hit[] = [];
  const undoAll = () => Promise.all(hits.map((h) => h.undo()));
  for (const rule of rules) {
    const h = await hit(rule);
    hits.push(h);
    if (h.count > rule.limit) {
      await undoAll();
      const error = refused(rule);
      throw refusal?.() ?? error;
    }
  }
  let failed = false;
  try {
    return await run();
  } catch (error) {
    failed = isFailure(error);
    throw error;
  } finally {
    if (!failed) await undoAll();
  }
}
