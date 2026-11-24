/**
 * Worker da outbox: publica eventos de domínio (checkin.accepted, order.paid) no Redis Pub/Sub
 * (`vn:events:<organizationId>`) e liberta reservas expiradas periodicamente.
 *
 * Garantia: at-least-once. Os eventos são escritos na outbox na mesma transação do facto de
 * negócio; se o Redis falhar, ficam por publicar e são reenviados. Consumidores devem ser
 * idempotentes. Executar UMA instância (ver ADR-0006).
 */
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { releaseExpiredReservations } from "../src/modules/ticketing/application/reservations";

const db = new PrismaClient();
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL em falta");
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
redis.on("error", (e) => log("warn", "redis.error", { message: e.message }));

const POLL_MS = 1000;
const RESERVATION_SWEEP_MS = 60_000;
let running = true;

function log(level: string, msg: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }));
}

async function publishBatch(): Promise<number> {
  const batch = await db.outboxEvent.findMany({
    where: { publishedAt: null, attempts: { lt: 20 } },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  let published = 0;
  for (const evt of batch) {
    try {
      await redis.publish(
        `vn:events:${evt.organizationId ?? "platform"}`,
        JSON.stringify({ id: evt.id, topic: evt.topic, payload: evt.payload, createdAt: evt.createdAt }),
      );
      await db.outboxEvent.update({ where: { id: evt.id }, data: { publishedAt: new Date(), attempts: { increment: 1 } } });
      published++;
    } catch (error) {
      await db.outboxEvent.update({
        where: { id: evt.id },
        data: { attempts: { increment: 1 }, lastError: error instanceof Error ? error.message.slice(0, 300) : "erro" },
      });
      break; // Redis indisponível: tentar de novo no próximo ciclo
    }
  }
  return published;
}

async function main() {
  log("info", "outbox.worker_started");
  let lastSweep = 0;
  while (running) {
    try {
      const n = await publishBatch();
      if (n > 0) log("info", "outbox.published", { count: n });
      if (Date.now() - lastSweep > RESERVATION_SWEEP_MS) {
        lastSweep = Date.now();
        await releaseExpiredReservations(db, { limit: 500 });
      }
    } catch (error) {
      log("error", "outbox.cycle_failed", { message: error instanceof Error ? error.message : String(error) });
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  await db.$disconnect();
  redis.disconnect();
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    log("info", "outbox.worker_stopping", { signal: sig });
    running = false;
  });
}

void main();
