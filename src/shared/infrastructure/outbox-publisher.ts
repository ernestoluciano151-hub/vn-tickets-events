import type { Prisma, PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { logger } from "./logger";
import { REQUEST_ID_PATTERN } from "./request-context";

/**
 * Publicação da outbox no Redis Pub/Sub (`vn:events:<organizationId>`), usada pelo worker.
 *
 * At-least-once: um evento só fica `publishedAt` depois de publicado; se o Redis falhar,
 * conta a tentativa e o ciclo pára (tenta de novo no seguinte). Ao fim de
 * `OUTBOX_MAX_ATTEMPTS` o evento deixa de ser tentado e conta como "morto" nas métricas.
 *
 * Correlação (ADR-0015): `enqueueOutbox` grava o `requestId` do pedido em `payload._requestId`;
 * aqui volta a aparecer nos logs e no envelope publicado (`requestId`), fora do payload.
 */
export const OUTBOX_MAX_ATTEMPTS = 20;
export const OUTBOX_REQUEST_ID_FIELD = "_requestId";

export interface PublishResult {
  published: number;
  failed: number;
  abandoned: number;
}

function splitPayload(payload: Prisma.JsonValue): { payload: Prisma.JsonValue; requestId: string | undefined } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { payload, requestId: undefined };
  const { [OUTBOX_REQUEST_ID_FIELD]: raw, ...rest } = payload as Record<string, Prisma.JsonValue>;
  const requestId = typeof raw === "string" && REQUEST_ID_PATTERN.test(raw) ? raw : undefined;
  return { payload: rest, requestId };
}

export async function publishOutboxBatch(
  db: PrismaClient,
  redis: Pick<Redis, "publish">,
  opts: { limit?: number } = {},
): Promise<PublishResult> {
  const batch = await db.outboxEvent.findMany({
    where: { publishedAt: null, attempts: { lt: OUTBOX_MAX_ATTEMPTS } },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 100,
  });
  const result: PublishResult = { published: 0, failed: 0, abandoned: 0 };
  for (const evt of batch) {
    const { payload, requestId } = splitPayload(evt.payload);
    try {
      await redis.publish(
        `vn:events:${evt.organizationId ?? "platform"}`,
        JSON.stringify({ id: evt.id, topic: evt.topic, payload, createdAt: evt.createdAt, requestId }),
      );
      await db.outboxEvent.update({ where: { id: evt.id }, data: { publishedAt: new Date(), attempts: { increment: 1 } } });
      result.published++;
      logger.debug("outbox.event_published", {
        requestId,
        outboxEventId: evt.id,
        topic: evt.topic,
        lagMs: Date.now() - evt.createdAt.getTime(),
      });
    } catch (error) {
      result.failed++;
      const attempts = evt.attempts + 1;
      await db.outboxEvent.update({
        where: { id: evt.id },
        data: { attempts: { increment: 1 }, lastError: error instanceof Error ? error.message.slice(0, 300) : "erro" },
      });
      if (attempts >= OUTBOX_MAX_ATTEMPTS) {
        result.abandoned++;
        logger.error("outbox.event_abandoned", { requestId, outboxEventId: evt.id, topic: evt.topic, attempts });
      } else {
        logger.warn("outbox.publish_failed", { requestId, outboxEventId: evt.id, topic: evt.topic, attempts, error });
      }
      break; // Redis indisponível: tentar de novo no próximo ciclo
    }
  }
  return result;
}
