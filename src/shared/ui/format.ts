import type { CheckinResult, OrderStatus, PayoutStatus, RefundStatus, TicketStatus, EventStatus, BatchStatus } from "@prisma/client";
import { type CurrencyCode, formatMoney, money } from "@/shared/domain/money";

export const fmtMoney = (amountMinor: bigint, currency: CurrencyCode) => formatMoney(money(amountMinor, currency));

export const fmtInt = (n: number) => new Intl.NumberFormat("pt-PT").format(n);

type Tone = "success" | "warning" | "danger" | "neutral" | "brand" | "vip";

export const EVENT_STATUS: Record<EventStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: "Rascunho", tone: "neutral" },
  PUBLISHED: { label: "Publicado", tone: "success" },
  CANCELLED: { label: "Cancelado", tone: "danger" },
  ENDED: { label: "Terminado", tone: "neutral" },
};

export const BATCH_STATUS: Record<BatchStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: "Rascunho", tone: "neutral" },
  ON_SALE: { label: "À venda", tone: "success" },
  PAUSED: { label: "Pausado", tone: "warning" },
  CLOSED: { label: "Encerrado", tone: "neutral" },
};

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: Tone }> = {
  PENDING_PAYMENT: { label: "A aguardar pagamento", tone: "warning" },
  PAID: { label: "Pago", tone: "success" },
  EXPIRED: { label: "Reserva expirada", tone: "neutral" },
  CANCELLED: { label: "Cancelado", tone: "neutral" },
  PAYMENT_REVIEW: { label: "Pagamento em revisão", tone: "warning" },
  REFUNDED: { label: "Reembolsado", tone: "neutral" },
  PARTIALLY_REFUNDED: { label: "Parcialmente reembolsado", tone: "warning" },
};

export const TICKET_STATUS: Record<TicketStatus, { label: string; tone: Tone }> = {
  VALID: { label: "Válido", tone: "brand" },
  CHECKED_IN: { label: "Entrada registada", tone: "success" },
  CANCELLED: { label: "Cancelado", tone: "danger" },
  REFUNDED: { label: "Reembolsado", tone: "danger" },
};

export const CHECKIN_RESULT: Record<CheckinResult, { label: string; tone: Tone }> = {
  ACCEPTED: { label: "Autorizado", tone: "success" },
  DUPLICATE: { label: "Duplicado", tone: "danger" },
  INVALID: { label: "Inválido", tone: "danger" },
  REFUNDED: { label: "Reembolsado", tone: "danger" },
  CANCELLED: { label: "Cancelado", tone: "danger" },
  WRONG_EVENT: { label: "Outro evento", tone: "warning" },
  GATE_NOT_AUTHORIZED: { label: "Portaria não autorizada", tone: "warning" },
};

export const REFUND_STATUS: Record<RefundStatus, { label: string; tone: Tone }> = {
  REQUESTED: { label: "Por decidir", tone: "warning" },
  APPROVED: { label: "Aprovado", tone: "brand" },
  PROCESSING: { label: "Em processamento", tone: "brand" },
  SUCCEEDED: { label: "Reembolsado", tone: "success" },
  FAILED: { label: "Falhou", tone: "danger" },
  REJECTED: { label: "Recusado", tone: "neutral" },
};

export const PAYOUT_STATUS: Record<PayoutStatus, { label: string; tone: Tone }> = {
  REQUESTED: { label: "Por aprovar", tone: "warning" },
  APPROVED: { label: "Aprovado", tone: "brand" },
  PROCESSING: { label: "Em transferência", tone: "brand" },
  PAID: { label: "Transferido", tone: "success" },
  FAILED: { label: "Falhou", tone: "danger" },
  REJECTED: { label: "Recusado", tone: "neutral" },
  CANCELLED: { label: "Cancelado", tone: "neutral" },
};
