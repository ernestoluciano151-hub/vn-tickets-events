import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { collectProcessMetrics, getMetrics, Registry } from "./metrics";
import { probe, readOperationalSnapshot, type OperationalSnapshot } from "./ops-status";
import { localListenerCount } from "./realtime";
import {
  heartbeatAgeSeconds,
  readWorkerStatus,
  WORKER_HEARTBEAT_STALE_SECONDS,
  WORKER_KEYS,
  type WorkerKeys,
  type WorkerStatName,
  type WorkerStatus,
} from "./worker-status";

/**
 * Exposição completa para o Prometheus (ADR-0015):
 * 1. métricas em memória deste processo (HTTP, check-in, webhooks, autenticação, rate limiting);
 * 2. estado lido no momento da recolha (PostgreSQL, Redis, worker), num registo novo a cada
 *    recolha — se uma dependência falhar, as séries dela desaparecem em vez de ficarem com
 *    valores antigos, e `vn_dependency_up` passa a 0.
 */
export interface ExpositionDeps {
  db: PrismaClient;
  redis: Pick<Redis, "ping" | "set" | "get" | "hincrby" | "hgetall">;
  workerKeys?: WorkerKeys;
}

const WORKER_COUNTERS: Record<WorkerStatName, string> = {
  published: "Eventos da outbox publicados pelo worker.",
  publish_failures: "Falhas de publicação da outbox (Redis indisponível).",
  abandoned: "Eventos da outbox abandonados por excederem as tentativas.",
  cycle_failures: "Ciclos do worker que falharam com erro inesperado.",
  reservations_released: "Reservas expiradas libertadas pelo worker.",
  subscriptions_renewed: "Subscrições renovadas com cobrança confirmada (ADR-0017).",
  subscription_renewal_failures: "Cobranças de renovação recusadas pelo provider.",
  subscriptions_ended: "Subscrições terminadas (canceladas ou sem pagamento depois da tolerância).",
  emails_sent: "Emails aceites pelo fornecedor (ou pelo envio simulado) — ADR-0018.",
  email_send_failures: "Falhas temporárias no envio de emails (voltam a ser tentados).",
  emails_failed: "Emails que ficaram FAILED (recusa definitiva, link expirado ou tentativas esgotadas).",
};

export async function renderOperationalMetrics(deps: ExpositionDeps): Promise<string> {
  const started = performance.now();
  const app = getMetrics();
  collectProcessMetrics(app);

  const scrape = new Registry();
  const up = scrape.gauge("vn_dependency_up", "Dependência acessível no momento da recolha (1) ou não (0).", ["dependency"]);

  let snapshot: OperationalSnapshot | null = null;
  let worker: WorkerStatus | null = null;
  const [database, redis] = await Promise.all([
    probe(async () => {
      snapshot = await readOperationalSnapshot(deps.db);
    }, 2500),
    probe(async () => {
      await deps.redis.ping();
      worker = await readWorkerStatus(deps.redis, deps.workerKeys ?? WORKER_KEYS);
    }),
  ]);
  up.set({ dependency: "postgres" }, database.ok ? 1 : 0);
  up.set({ dependency: "redis" }, redis.ok ? 1 : 0);

  const snap = snapshot as OperationalSnapshot | null;
  if (snap) {
    const g = (name: string, help: string, value: number) => scrape.gauge(name, help).set({}, value);
    g("vn_outbox_pending_events", "Eventos da outbox por publicar (dentro do limite de tentativas).", snap.outboxPending);
    g("vn_outbox_oldest_pending_age_seconds", "Idade do evento da outbox mais antigo por publicar (0 = nenhum).", snap.outboxOldestAgeSeconds);
    g("vn_outbox_dead_events", "Eventos da outbox que esgotaram as tentativas de publicação.", snap.outboxDead);
    g("vn_webhook_events_failed", "Webhooks de pagamento em estado FAILED (à espera de reenvio do provider).", snap.webhooksFailed);
    g("vn_webhook_events_stuck", "Webhooks gravados mas não processados há mais de 5 minutos.", snap.webhooksStuck);
    g("vn_refunds_failed", "Reembolsos em estado FAILED (precisam de nova tentativa ou decisão).", snap.refundsFailed);
    g("vn_refunds_stuck", "Reembolsos em PROCESSING sem confirmação do provider há mais de 30 minutos.", snap.refundsStuck);
    g("vn_reservations_overdue", "Reservas expiradas há mais de 5 minutos e ainda não libertadas.", snap.reservationsOverdue);
    g("vn_emails_pending_overdue", "Emails por enviar há mais de 15 minutos (worker parado ou fornecedor indisponível).", snap.emailsOverdue);
    g("vn_emails_failed", "Emails em estado FAILED (não voltam a ser tentados sozinhos).", snap.emailsFailed);
  }

  const ws = worker as WorkerStatus | null;
  if (ws) {
    const age = heartbeatAgeSeconds(ws.heartbeat);
    scrape
      .gauge("vn_worker_up", "Worker da outbox com heartbeat recente (1) ou sem heartbeat (0).")
      .set({}, age !== null && age <= WORKER_HEARTBEAT_STALE_SECONDS ? 1 : 0);
    if (ws.heartbeat) {
      scrape
        .gauge("vn_worker_last_heartbeat_timestamp_seconds", "Hora do último heartbeat do worker (epoch, segundos).")
        .set({}, Math.floor(ws.heartbeat.ts / 1000));
      scrape
        .gauge("vn_worker_start_time_seconds", "Hora de arranque do worker (epoch, segundos).")
        .set({}, Math.floor(ws.heartbeat.startedAt / 1000));
    }
    for (const [name, help] of Object.entries(WORKER_COUNTERS) as [WorkerStatName, string][]) {
      scrape.counter(`vn_worker_${name}_total`, help).inc({}, ws.stats[name] ?? 0);
    }
  }

  scrape.gauge("vn_realtime_connections", "Ligações SSE abertas neste processo.").set({}, localListenerCount());
  scrape
    .gauge("vn_metrics_scrape_duration_seconds", "Tempo a recolher o estado operacional.")
    .set({}, Math.round(performance.now() - started) / 1000);

  return app.registry.render() + scrape.render();
}
