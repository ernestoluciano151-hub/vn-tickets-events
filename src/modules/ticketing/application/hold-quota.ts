import { AppError } from "@/shared/domain/errors";
import { networkOf } from "@/shared/domain/ip";
import { hmacSha256Hex } from "@/shared/infrastructure/crypto";
import type { Tx } from "@/shared/infrastructure/db";
import { countRateLimited } from "@/shared/infrastructure/metrics";

/**
 * Limites de reservas POR PAGAR (ADR-0023). Travam a retenção de lugares: contam o que está preso neste
 * momento, não a velocidade dos pedidos, por isso quem paga liberta logo a sua parte.
 */
export interface BuyerOrigin {
  ip: string;
  /** Identificador da sessão de compra; `null` se o browser não a apresentou. */
  sessionId: string | null;
}

/** Por email e por sessão, em cada evento. */
export const MAX_PENDING_ORDERS = 3;
export const MAX_PENDING_TICKETS = 40;

/**
 * Lugares de um lote que um só IP pode ter por pagar: um quarto do lote. Nos lotes pequenos, um quarto
 * seriam poucos compradores: conta 40 lugares, sem nunca passar de metade do lote.
 */
export function maxPendingPerIp(batchTotal: number): number {
  return Math.min(Math.ceil(batchTotal / 2), Math.max(40, Math.ceil(batchTotal / 4)));
}

export interface OriginHashes {
  originIpHash: string | null;
  originSessionHash: string | null;
}

/** A origem só interessa enquanto o pedido está pendente: apagar em todas as saídas desse estado. */
export const CLEARED_ORIGIN: OriginHashes = { originIpHash: null, originSessionHash: null };

/** HMAC com o evento: não se recupera o IP sem o segredo nem se cruzam compradores entre eventos. */
export function hashOrigin(secret: string, eventId: string, origin: BuyerOrigin | null): OriginHashes {
  if (!origin) return { ...CLEARED_ORIGIN };
  const hash = (kind: string, value: string) => hmacSha256Hex(secret, `hold-${kind}:${eventId}:${value}`).slice(0, 32);
  return {
    originIpHash: hash("ip", networkOf(origin.ip)),
    originSessionHash: origin.sessionId ? hash("session", origin.sessionId) : null,
  };
}

interface HoldRequest {
  eventId: string;
  buyerEmail: string;
  origin: OriginHashes;
  lines: { batch: { id: string; quantityTotal: number }; quantity: number }[];
  now: Date;
}

function refuse(rule: string, message: string): never {
  countRateLimited(`hold:${rule}`);
  throw new AppError("RATE_LIMITED", message);
}

/** Chamar dentro da transação do checkout, com os lotes já bloqueados e antes de criar o pedido. */
export async function assertHoldQuota(tx: Tx, req: HoldRequest): Promise<void> {
  const { eventId, buyerEmail, now } = req;
  const { originIpHash, originSessionHash } = req.origin;

  const [mine] = await tx.$queryRaw<
    { emailOrders: number; emailTickets: number; sessionOrders: number; sessionTickets: number }[]
  >`
    SELECT count(DISTINCT o.id) FILTER (WHERE o.buyer_email = ${buyerEmail})::int AS "emailOrders",
           coalesce(sum(i.quantity) FILTER (WHERE o.buyer_email = ${buyerEmail}), 0)::int AS "emailTickets",
           count(DISTINCT o.id) FILTER (WHERE o.origin_session_hash = ${originSessionHash})::int AS "sessionOrders",
           coalesce(sum(i.quantity) FILTER (WHERE o.origin_session_hash = ${originSessionHash}), 0)::int AS "sessionTickets"
      FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.event_id = ${eventId}::uuid AND o.status = 'PENDING_PAYMENT' AND o.reservation_expires_at > ${now}
       AND (o.buyer_email = ${buyerEmail} OR o.origin_session_hash = ${originSessionHash})`;
  const requested = req.lines.reduce((sum, l) => sum + l.quantity, 0);
  const over = (orders: number, tickets: number) => orders >= MAX_PENDING_ORDERS || tickets + requested > MAX_PENDING_TICKETS;
  // A mesma mensagem nos dois casos, para não confirmar que um email alheio tem reservas.
  const mineMessage = "Tem demasiadas reservas por pagar para este evento. Conclua o pagamento de uma delas ou aguarde que expirem.";
  if (over(mine.sessionOrders, mine.sessionTickets)) refuse("session", mineMessage);
  if (over(mine.emailOrders, mine.emailTickets)) refuse("email", mineMessage);

  if (!originIpHash) return;
  const held = await tx.$queryRaw<{ batchId: string; tickets: number }[]>`
    SELECT i.batch_id AS "batchId", sum(i.quantity)::int AS tickets
      FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.event_id = ${eventId}::uuid AND o.status = 'PENDING_PAYMENT' AND o.reservation_expires_at > ${now}
       AND o.origin_ip_hash = ${originIpHash}
     GROUP BY i.batch_id`;
  for (const { batch, quantity } of req.lines) {
    // Sem nada preso neste lote, a primeira compra do IP passa sempre (lotes muito pequenos).
    const pending = held.find((h) => h.batchId === batch.id)?.tickets ?? 0;
    if (pending > 0 && pending + quantity > maxPendingPerIp(batch.quantityTotal)) {
      refuse("ip", "Há muitas reservas por pagar a partir da mesma ligação à Internet. Tente novamente dentro de alguns minutos.");
    }
  }
}
