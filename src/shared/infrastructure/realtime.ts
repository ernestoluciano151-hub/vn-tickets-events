import "server-only";
import { Redis } from "ioredis";
import { logger } from "./logger";

/**
 * Hub de tempo real (Redis Pub/Sub → Server-Sent Events).
 *
 * O worker da outbox publica eventos de domínio em `vn:events:<organizationId>`. Cada processo
 * da app mantém UMA ligação de subscrição partilhada e distribui as mensagens pelos ouvintes
 * locais (um por ligação SSE). Os canais são subscritos por contagem de referências.
 *
 * Isto é apenas um sinal de "algo mudou": os dados são sempre relidos do PostgreSQL pela página.
 * Se o Redis falhar, os clientes continuam com polling de recurso (ver live-refresh.tsx).
 */

export interface DomainSignal {
  topic: string;
  eventId: string | null;
}

type Listener = (signal: DomainSignal) => void;

interface Hub {
  subscriber: Redis;
  listeners: Map<string, Set<Listener>>;
}

const globalForHub = globalThis as unknown as { realtimeHub?: Hub };

export function channelFor(organizationId: string): string {
  return `vn:events:${organizationId}`;
}

/** Extrai o mínimo necessário de uma mensagem da outbox (sem dados pessoais). */
export function parseSignal(message: string): DomainSignal | null {
  try {
    const parsed = JSON.parse(message) as { topic?: unknown; payload?: { eventId?: unknown } };
    if (typeof parsed.topic !== "string") return null;
    const eventId = typeof parsed.payload?.eventId === "string" ? parsed.payload.eventId : null;
    return { topic: parsed.topic, eventId };
  } catch {
    return null;
  }
}

function getHub(): Hub {
  if (globalForHub.realtimeHub) return globalForHub.realtimeHub;
  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL em falta");
  const subscriber = new Redis(url, {
    maxRetriesPerRequest: null, // ligação de subscrição: reconecta indefinidamente
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  const hub: Hub = { subscriber, listeners: new Map() };
  subscriber.on("error", (err) => logger.warn("realtime.redis_error", { error: err }));
  subscriber.on("message", (channel: string, message: string) => {
    const set = hub.listeners.get(channel);
    if (!set || set.size === 0) return;
    const signal = parseSignal(message);
    if (!signal) return;
    for (const listener of set) {
      try {
        listener(signal);
      } catch (error) {
        logger.warn("realtime.listener_failed", { error });
      }
    }
  });
  globalForHub.realtimeHub = hub;
  return hub;
}

/** Subscreve os sinais de uma organização. Devolve a função para cancelar. */
export function subscribeOrganization(organizationId: string, listener: Listener): () => void {
  const hub = getHub();
  const channel = channelFor(organizationId);
  let set = hub.listeners.get(channel);
  if (!set) {
    set = new Set();
    hub.listeners.set(channel, set);
    hub.subscriber.subscribe(channel).catch((error) => logger.warn("realtime.subscribe_failed", { error }));
  }
  set.add(listener);
  return () => {
    const current = hub.listeners.get(channel);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      hub.listeners.delete(channel);
      hub.subscriber.unsubscribe(channel).catch(() => undefined);
    }
  };
}

/** Número de ligações locais (para métricas/diagnóstico). */
export function localListenerCount(): number {
  const hub = globalForHub.realtimeHub;
  if (!hub) return 0;
  let n = 0;
  for (const set of hub.listeners.values()) n += set.size;
  return n;
}
