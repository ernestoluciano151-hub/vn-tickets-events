/**
 * Worker da outbox: publica eventos de domínio (checkin.accepted, order.paid) no Redis Pub/Sub
 * (`vn:events:<organizationId>`), liberta reservas expiradas, trata as renovações das subscrições
 * (ADR-0017) e envia os emails da fila (ADR-0018) periodicamente.
 *
 * Garantia: at-least-once. Os eventos são escritos na outbox na mesma transação do facto de
 * negócio; se o Redis falhar, ficam por publicar e são reenviados. Consumidores devem ser
 * idempotentes. Executar UMA instância (ver ADR-0006).
 *
 * Monitorização (ADR-0015): heartbeat e contadores no Redis (lidos pela app em
 * `/api/health/ready` e `/api/internal/metrics`), ficheiro de heartbeat local para o healthcheck
 * do contentor e logs JSON com o `requestId` do pedido que originou cada evento.
 */
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { processEmailQueue, queueEnterpriseContractNotices, queueTrialEndingNotices } from "../src/modules/notifications/application/emails";
import { getEmailGateway } from "../src/modules/notifications/infrastructure/registry";
import { processDueSubscriptions } from "../src/modules/subscriptions/application/subscriptions";
import { getSubscriptionBillingGateway } from "../src/modules/subscriptions/infrastructure/registry";
import { releaseExpiredReservations } from "../src/modules/ticketing/application/reservations";
import { logger, setLogService } from "../src/shared/infrastructure/logger";
import { publishOutboxBatch } from "../src/shared/infrastructure/outbox-publisher";
import {
  incrementWorkerStats,
  type WorkerStatName,
  writeWorkerHeartbeat,
} from "../src/shared/infrastructure/worker-status";

setLogService("worker");

const db = new PrismaClient();
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL em falta");
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
redis.on("error", (e) => logger.warn("redis.error", { message: e.message }));

const POLL_MS = 1000;
const RESERVATION_SWEEP_MS = 60_000;
/** Renovações, fins de período e cobranças sem resposta (ADR-0017). */
const SUBSCRIPTION_SWEEP_MS = 5 * 60_000;
const HEARTBEAT_MS = 10_000;
/** Fila de emails (ADR-0018). */
const EMAIL_SWEEP_MS = 5_000;
/** Os links dos emails precisam do URL público e do segredo de onde derivam os tokens. */
const emailDeps =
  process.env.APP_URL && process.env.ORDER_ACCESS_SECRET
    ? { appUrl: process.env.APP_URL, linkSecret: process.env.ORDER_ACCESS_SECRET }
    : null;
if (!emailDeps) logger.error("email.worker_disabled", { reason: "APP_URL ou ORDER_ACCESS_SECRET em falta" });
/** Lido pelo healthcheck do contentor (docker-compose.yml); não depende do Redis. */
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/outbox-worker.heartbeat";
const startedAt = Date.now();
let running = true;

/** Contadores acumulados até o Redis os aceitar (não se perdem durante uma falha curta). */
const pending: Partial<Record<WorkerStatName, number>> = {};
function count(name: WorkerStatName, by: number) {
  if (by > 0) pending[name] = (pending[name] ?? 0) + by;
}

async function heartbeat(): Promise<void> {
  try {
    writeFileSync(HEARTBEAT_FILE, String(Date.now()));
  } catch (error) {
    logger.warn("outbox.heartbeat_file_failed", { error });
  }
  try {
    await writeWorkerHeartbeat(redis, { ts: Date.now(), startedAt });
    const flushing = { ...pending };
    for (const k of Object.keys(flushing) as WorkerStatName[]) delete pending[k];
    try {
      await incrementWorkerStats(redis, flushing);
    } catch (error) {
      for (const [k, v] of Object.entries(flushing) as [WorkerStatName, number][]) count(k, v);
      throw error;
    }
  } catch (error) {
    logger.warn("outbox.heartbeat_failed", { error });
  }
}

async function main() {
  logger.info("outbox.worker_started", { pid: process.pid });
  let lastSweep = 0;
  let lastSubscriptionSweep = 0;
  let lastEmailSweep = 0;
  let lastHeartbeat = 0;
  while (running) {
    try {
      const result = await publishOutboxBatch(db, redis);
      count("published", result.published);
      count("publish_failures", result.failed);
      count("abandoned", result.abandoned);
      if (result.published > 0) logger.info("outbox.published", { count: result.published });
      if (Date.now() - lastSweep > RESERVATION_SWEEP_MS) {
        lastSweep = Date.now();
        count("reservations_released", await releaseExpiredReservations(db, { limit: 500 }));
      }
      if (Date.now() - lastSubscriptionSweep > SUBSCRIPTION_SWEEP_MS) {
        lastSubscriptionSweep = Date.now();
        const subs = await processDueSubscriptions(db, getSubscriptionBillingGateway);
        count("subscriptions_renewed", subs.renewed);
        count("subscription_renewal_failures", subs.failed);
        count("subscriptions_ended", subs.ended);
        if (subs.renewed + subs.failed + subs.ended + subs.verified > 0) logger.info("subscriptions.processed", subs);
        const notices = await queueTrialEndingNotices(db);
        if (notices > 0) logger.info("email.trial_notices_queued", { count: notices });
        const contractNotices = await queueEnterpriseContractNotices(db);
        if (contractNotices > 0) logger.info("email.enterprise_notices_queued", { count: contractNotices });
      }
      if (emailDeps && Date.now() - lastEmailSweep > EMAIL_SWEEP_MS) {
        lastEmailSweep = Date.now();
        const emails = await processEmailQueue(db, getEmailGateway, emailDeps);
        count("emails_sent", emails.sent);
        count("email_send_failures", emails.retried);
        count("emails_failed", emails.failed);
      }
    } catch (error) {
      count("cycle_failures", 1);
      logger.error("outbox.cycle_failed", { error });
    }
    if (Date.now() - lastHeartbeat >= HEARTBEAT_MS) {
      lastHeartbeat = Date.now();
      await heartbeat();
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  await db.$disconnect();
  redis.disconnect();
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    logger.info("outbox.worker_stopping", { signal: sig });
    running = false;
  });
}

void main();
