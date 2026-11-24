import { Redis } from "ioredis";
import { logger } from "./logger";

/**
 * Redis é usado para rate limiting e Pub/Sub. NÃO é fonte de verdade para o estado
 * dos bilhetes (ver ADR-0003). Timeouts baixos: se o Redis falhar, a app degrada.
 */
const globalForRedis = globalThis as unknown as { redis?: Redis };

export function getRedis(): Redis {
  if (globalForRedis.redis) return globalForRedis.redis;
  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL em falta");
  const client = new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    // A fila offline permite os primeiros comandos enquanto a ligação abre; o commandTimeout
    // garante que nenhum pedido fica bloqueado se o Redis estiver em baixo.
    commandTimeout: 500,
    enableOfflineQueue: true,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  });
  client.on("error", (err) => logger.warn("redis.error", { error: err }));
  globalForRedis.redis = client;
  return client;
}
