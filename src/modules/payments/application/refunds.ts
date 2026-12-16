import type { PaymentProvider, Prisma, PrismaClient, RefundStatus } from "@prisma/client";
import { queueRefundEmail } from "@/modules/notifications/application/emails";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { type CurrencyCode, MoneyError, money, parseMajorToMinor } from "@/shared/domain/money";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import { type DbClient, type Tx, isUniqueViolation } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import type { PaymentGateway, VerifiedWebhookEvent } from "../domain/gateway";
import {
  REFUND_REASON_MAX,
  REFUND_REASON_MIN,
  REFUND_STUCK_AFTER_MS,
  REJECTION_REASON_MAX,
  allocateNetPrices,
  buyerMayRequestRefund,
  settledRefundStatus,
} from "../domain/refunds";

/**
 * Reembolsos (ADR-0014).
 *
 * Fluxo: pedido (comprador) ou criação direta (equipa) → aprovação, que numa só transação anula os
 * bilhetes e devolve os lugares ao lote → pedido ao provider fora da transação → confirmação
 * (síncrona ou por webhook) que lança o estorno no ledger e atualiza pagamento e pedido.
 *
 * Ordem de locks igual à confirmação de pagamentos: pagamento → pedido → bilhetes/lotes.
 */

export type GatewayResolver = (provider: PaymentProvider) => PaymentGateway;

/** Pagamentos que ainda podem ter dinheiro por devolver. */
const REFUNDABLE_PAYMENT_STATUSES = ["SUCCEEDED", "PARTIALLY_REFUNDED"] as const;
/** Estados de pedido em que a equipa pode reembolsar. */
const REFUNDABLE_ORDER_STATUSES = ["PAID", "PARTIALLY_REFUNDED", "PAYMENT_REVIEW"] as const;

/* ------------------------------------------------------------------ leitura */

const orderInclude = {
  event: { select: { id: true, title: true, status: true, startsAt: true, timezone: true } },
  coupon: { select: { batches: { select: { batchId: true } } } },
  tickets: {
    orderBy: [{ batchId: "asc" }, { sequence: "asc" }],
    include: { orderItem: { select: { unitPriceMinor: true, batchNameSnapshot: true } } },
  },
  payments: { orderBy: { createdAt: "desc" } },
  refunds: {
    orderBy: { createdAt: "desc" },
    include: {
      tickets: { select: { ticketId: true, amountMinor: true } },
      requestedBy: { select: { name: true } },
      decidedBy: { select: { name: true } },
    },
  },
} satisfies Prisma.OrderInclude;

type LoadedOrder = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export interface RefundTicketView {
  id: string;
  publicCode: string;
  batchName: string;
  holderName: string;
  status: LoadedOrder["tickets"][number]["status"];
  netMinor: bigint;
  /** Só bilhetes VALID podem ser reembolsados (os que já entraram não). */
  refundable: boolean;
}

export interface OrderRefundState {
  order: LoadedOrder;
  currency: CurrencyCode;
  tickets: RefundTicketView[];
  /** Pagamento confirmado com saldo por devolver, se existir. */
  payment: LoadedOrder["payments"][number] | null;
  /** Soma dos reembolsos não recusados (inclui os em curso e os falhados, que podem ser repetidos). */
  committedMinor: bigint;
  refundedMinor: bigint;
  remainingMinor: bigint;
  openRequest: LoadedOrder["refunds"][number] | null;
  /** Pedido em revisão sem bilhetes emitidos: o reembolso é do pagamento inteiro. */
  wholePaymentOnly: boolean;
}

function buildState(order: LoadedOrder): OrderRefundState {
  const currency = order.currency as CurrencyCode;
  const eligible = order.coupon ? order.coupon.batches.map((b) => b.batchId) : null;
  const net = allocateNetPrices(
    order.tickets.map((t) => ({ id: t.id, batchId: t.batchId, unitPriceMinor: t.orderItem.unitPriceMinor })),
    order.tickets.length > 0 ? order.discountMinor : 0n,
    eligible,
  );
  const payment = order.payments.find((p) => (REFUNDABLE_PAYMENT_STATUSES as readonly string[]).includes(p.status)) ?? null;
  const live = order.refunds.filter((r) => r.status !== "REJECTED");
  const committedMinor = live.reduce((acc, r) => acc + r.amountMinor, 0n);
  const refundedMinor = live.filter((r) => r.status === "SUCCEEDED").reduce((acc, r) => acc + r.amountMinor, 0n);
  const openRequest = order.refunds.find((r) => r.status === "REQUESTED") ?? null;
  // Bilhetes já pedidos pelo comprador ficam reservados para essa decisão.
  const requested = new Set(openRequest?.tickets.map((t) => t.ticketId) ?? []);
  return {
    order,
    currency,
    tickets: order.tickets.map((t) => ({
      id: t.id,
      publicCode: t.publicCode,
      batchName: t.orderItem.batchNameSnapshot,
      holderName: t.holderName,
      status: t.status,
      netMinor: net.get(t.id) ?? 0n,
      refundable: t.status === "VALID" && !requested.has(t.id),
    })),
    payment,
    committedMinor,
    refundedMinor,
    remainingMinor: payment ? payment.amountMinor - committedMinor : 0n,
    openRequest,
    wholePaymentOnly: order.status === "PAYMENT_REVIEW" && order.tickets.length === 0,
  };
}

async function loadOrder(client: DbClient, where: Prisma.OrderWhereInput): Promise<OrderRefundState> {
  const order = await client.order.findFirst({ where, include: orderInclude });
  if (!order) throw new AppError("NOT_FOUND", "Pedido não encontrado.");
  return buildState(order);
}

/** Vista do pedido para a equipa (página de reembolso). */
export async function getOrderRefundState(db: PrismaClient, ctx: AuthContext, orderId: string): Promise<OrderRefundState> {
  assertCan(ctx, "order.read");
  if (!z.uuid().safeParse(orderId).success) throw new AppError("NOT_FOUND", "Pedido não encontrado.");
  return loadOrder(db, { id: orderId, organizationId: ctx.organizationId });
}

/** Vista do pedido para o comprador (a página pública já validou o token de acesso). */
export async function getBuyerRefundState(db: PrismaClient, orderId: string): Promise<OrderRefundState> {
  return loadOrder(db, { id: orderId });
}

/* ------------------------------------------------------------------ escrita: utilitários */

const reasonSchema = z
  .string()
  .trim()
  .min(REFUND_REASON_MIN, `Indique o motivo (pelo menos ${REFUND_REASON_MIN} caracteres).`)
  .max(REFUND_REASON_MAX, `Máximo de ${REFUND_REASON_MAX} caracteres.`);

const ticketIdsSchema = z
  .array(z.uuid("Bilhete inválido."))
  .max(500)
  .transform((ids) => [...new Set(ids)]);

const idempotencySchema = z.uuid("Formulário expirado. Recarregue a página.");

async function lockPaymentAndOrder(tx: Tx, paymentId: string, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
}

function pickTickets(state: OrderRefundState, ticketIds: readonly string[], field = "ticketIds") {
  if (state.wholePaymentOnly) {
    if (ticketIds.length > 0) throw new AppError("VALIDATION", "Este pedido não tem bilhetes emitidos.", { [field]: "Sem bilhetes." });
    return { tickets: [], maxMinor: state.remainingMinor };
  }
  if (ticketIds.length === 0) {
    throw new AppError("VALIDATION", "Escolha pelo menos um bilhete.", { [field]: "Escolha pelo menos um bilhete." });
  }
  const byId = new Map(state.tickets.map((t) => [t.id, t]));
  const tickets = ticketIds.map((id) => byId.get(id));
  if (tickets.some((t) => !t)) throw new AppError("VALIDATION", "Bilhete não pertence a este pedido.", { [field]: "Bilhete inválido." });
  const chosen = tickets as RefundTicketView[];
  const blocked = chosen.find((t) => !t.refundable);
  if (blocked) {
    const why =
      blocked.status === "CHECKED_IN"
        ? `O bilhete ${blocked.publicCode} já deu entrada e não pode ser reembolsado.`
        : blocked.status === "VALID"
          ? `O bilhete ${blocked.publicCode} já faz parte de um pedido de reembolso por decidir.`
          : `O bilhete ${blocked.publicCode} já foi reembolsado ou cancelado.`;
    throw new AppError("CONFLICT", why, { [field]: why });
  }
  const maxMinor = chosen.reduce((acc, t) => acc + t.netMinor, 0n);
  return { tickets: chosen, maxMinor: maxMinor < state.remainingMinor ? maxMinor : state.remainingMinor };
}

/**
 * Anula os bilhetes (VALID → REFUNDED) e devolve os lugares aos lotes, de forma atómica.
 * Um check-in concorrente que ganhe a corrida faz falhar a contagem e reverte tudo.
 */
async function voidTickets(tx: Tx, orderId: string, ticketIds: readonly string[]): Promise<void> {
  if (ticketIds.length === 0) return;
  const updated = await tx.ticket.updateMany({
    where: { id: { in: [...ticketIds] }, orderId, status: "VALID" },
    data: { status: "REFUNDED" },
  });
  if (updated.count !== ticketIds.length) {
    throw new AppError("CONFLICT", "Um dos bilhetes deu entrada ou foi reembolsado entretanto. Atualize a página.");
  }
  const perBatch = await tx.ticket.groupBy({ by: ["batchId"], where: { id: { in: [...ticketIds] } }, _count: { _all: true } });
  for (const b of perBatch.sort((x, y) => x.batchId.localeCompare(y.batchId))) {
    const n = b._count._all;
    const moved = await tx.$executeRaw`
      UPDATE ticket_batches SET quantity_sold = quantity_sold - ${n}, updated_at = now()
       WHERE id = ${b.batchId}::uuid AND quantity_sold >= ${n}`;
    if (moved !== 1) throw new Error(`Inconsistência de stock no lote ${b.batchId}`);
  }
}

function parseAmount(raw: string | undefined, currency: CurrencyCode, maxMinor: bigint): bigint {
  if (!raw || raw.trim() === "") return maxMinor;
  let value: bigint;
  try {
    value = parseMajorToMinor(raw, currency);
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError("VALIDATION", "Valor inválido.", { amount: "Valor inválido." });
    throw error;
  }
  if (value <= 0n) throw new AppError("VALIDATION", "O valor tem de ser positivo.", { amount: "O valor tem de ser positivo." });
  if (value > maxMinor) {
    const msg = "O valor não pode exceder o valor pago pelos bilhetes escolhidos.";
    throw new AppError("VALIDATION", msg, { amount: msg });
  }
  return value;
}

function mapWriteError(error: unknown): never {
  if (error instanceof Error && /reembolsos excedem o montante pago/.test(error.message)) {
    throw new AppError("CONFLICT", "O total dos reembolsos não pode exceder o valor pago.");
  }
  throw error;
}

/* ------------------------------------------------------------------ equipa: criar */

const staffSchema = z.object({
  orderId: z.uuid(),
  ticketIds: ticketIdsSchema,
  reason: reasonSchema,
  amount: z.string().max(30).optional(),
  idempotencyKey: idempotencySchema,
});

/**
 * Reembolso criado pela equipa (finance.refund): aprovado no momento e enviado ao provider.
 * Idempotente pela chave do formulário: um duplo envio devolve o mesmo reembolso.
 */
export async function createStaffRefund(
  db: PrismaClient,
  ctx: AuthContext,
  resolveGateway: GatewayResolver,
  raw: { orderId: unknown; ticketIds: unknown; reason: unknown; amount?: unknown; idempotencyKey: unknown },
): Promise<{ refundId: string; status: RefundStatus }> {
  assertCan(ctx, "finance.refund");
  const input = parseOrThrow(staffSchema, raw);

  const existing = await db.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) {
    if (existing.organizationId !== ctx.organizationId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
    return { refundId: existing.id, status: existing.status };
  }

  const preview = await loadOrder(db, { id: input.orderId, organizationId: ctx.organizationId });
  if (!preview.payment) throw new AppError("CONFLICT", "Este pedido não tem um pagamento confirmado por devolver.");
  resolveGateway(preview.payment.provider); // falha cedo se o meio de pagamento não suportar reembolsos aqui

  let created: { id: string; status: RefundStatus; replay: boolean };
  try {
    created = await db.$transaction(async (tx) => {
      await lockPaymentAndOrder(tx, preview.payment!.id, input.orderId);
      // Um envio duplicado que esperou pelo lock encontra aqui o reembolso do primeiro.
      const replay = await tx.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (replay) {
        if (replay.organizationId !== ctx.organizationId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
        return { id: replay.id, status: replay.status, replay: true };
      }
      const state = await loadOrder(tx, { id: input.orderId, organizationId: ctx.organizationId });
      if (!(REFUNDABLE_ORDER_STATUSES as readonly string[]).includes(state.order.status) || !state.payment) {
        throw new AppError("CONFLICT", "Este pedido não pode ser reembolsado no estado atual.");
      }
      if (state.openRequest) {
        throw new AppError("CONFLICT", "Há um pedido de reembolso do comprador por decidir. Aprove-o ou recuse-o primeiro.");
      }
      const { tickets, maxMinor } = pickTickets(state, input.ticketIds);
      if (maxMinor <= 0n) throw new AppError("CONFLICT", "Já não há valor por devolver neste pedido.");
      const amountMinor = parseAmount(input.amount, state.currency, maxMinor);
      const now = new Date();

      const refund = await tx.refund.create({
        data: {
          organizationId: ctx.organizationId,
          eventId: state.order.eventId,
          orderId: state.order.id,
          paymentId: state.payment.id,
          amountMinor,
          currency: state.order.currency,
          reason: input.reason,
          source: "STAFF",
          status: "PROCESSING",
          idempotencyKey: input.idempotencyKey,
          requestedByUserId: ctx.userId,
          decidedByUserId: ctx.userId,
          decidedAt: now,
          tickets: { create: tickets.map((t) => ({ ticketId: t.id, amountMinor: t.netMinor })) },
        },
      });
      await voidTickets(tx, state.order.id, tickets.map((t) => t.id));
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "refund.created",
        entityType: "Refund",
        entityId: refund.id,
        metadata: { orderId: state.order.id, amountMinor: amountMinor.toString(), tickets: tickets.length, source: "STAFF" },
      });
      await enqueueOutbox(tx, {
        organizationId: ctx.organizationId,
        topic: "refund.approved",
        payload: { refundId: refund.id, eventId: state.order.eventId },
      });
      return { id: refund.id, status: refund.status, replay: false };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const again = await db.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (again && again.organizationId === ctx.organizationId) return { refundId: again.id, status: again.status };
    }
    mapWriteError(error);
  }

  if (created.replay) return { refundId: created.id, status: created.status };
  const status = await dispatchRefund(db, resolveGateway, created.id);
  return { refundId: created.id, status };
}

/* ------------------------------------------------------------------ comprador: pedir */

const buyerSchema = z.object({
  ticketIds: ticketIdsSchema,
  reason: reasonSchema,
  idempotencyKey: idempotencySchema,
});

/**
 * Pedido de reembolso do comprador (página do pedido, acesso já validado pelo token HMAC).
 * Fica REQUESTED até a equipa decidir; os bilhetes continuam válidos até lá.
 */
export async function requestBuyerRefund(
  db: PrismaClient,
  orderId: string,
  raw: { ticketIds: unknown; reason: unknown; idempotencyKey: unknown },
  now = new Date(),
): Promise<{ refundId: string }> {
  const input = parseOrThrow(buyerSchema, raw);
  const existing = await db.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) {
    if (existing.orderId !== orderId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
    return { refundId: existing.id };
  }
  const preview = await loadOrder(db, { id: orderId });
  if (!preview.payment) throw new AppError("CONFLICT", "Este pedido não tem bilhetes reembolsáveis.");

  try {
    return await db.$transaction(async (tx) => {
      await lockPaymentAndOrder(tx, preview.payment!.id, orderId);
      const replay = await tx.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (replay) {
        if (replay.orderId !== orderId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
        return { refundId: replay.id };
      }
      const state = await loadOrder(tx, { id: orderId });
      const policy = buyerMayRequestRefund(state.order.event, state.order.status, now);
      if (!policy.allowed) throw new AppError("CONFLICT", policy.reason);
      if (!state.payment) throw new AppError("CONFLICT", "Este pedido não tem bilhetes reembolsáveis.");
      if (state.openRequest) throw new AppError("CONFLICT", "Já existe um pedido de reembolso a aguardar decisão.");
      const { tickets, maxMinor } = pickTickets(state, input.ticketIds);
      if (maxMinor <= 0n) throw new AppError("CONFLICT", "Já não há valor por devolver neste pedido.");

      const refund = await tx.refund.create({
        data: {
          organizationId: state.order.organizationId,
          eventId: state.order.eventId,
          orderId: state.order.id,
          paymentId: state.payment.id,
          amountMinor: maxMinor,
          currency: state.order.currency,
          reason: input.reason,
          source: "BUYER",
          status: "REQUESTED",
          idempotencyKey: input.idempotencyKey,
          tickets: { create: tickets.map((t) => ({ ticketId: t.id, amountMinor: t.netMinor })) },
        },
      });
      await recordAudit(tx, {
        organizationId: state.order.organizationId,
        action: "refund.requested",
        entityType: "Refund",
        entityId: refund.id,
        metadata: { orderId: state.order.id, amountMinor: maxMinor.toString(), tickets: tickets.length, source: "BUYER" },
      });
      await enqueueOutbox(tx, {
        organizationId: state.order.organizationId,
        topic: "refund.requested",
        payload: { refundId: refund.id, eventId: state.order.eventId },
      });
      return { refundId: refund.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const again = await db.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (again && again.orderId === orderId) return { refundId: again.id };
      throw new AppError("CONFLICT", "Já existe um pedido de reembolso a aguardar decisão.");
    }
    mapWriteError(error);
  }
}

/* ------------------------------------------------------------------ equipa: decidir */

async function loadRefundForOrg(client: DbClient, ctx: AuthContext, refundId: string) {
  if (!z.uuid().safeParse(refundId).success) throw new AppError("NOT_FOUND", "Reembolso não encontrado.");
  const refund = await client.refund.findFirst({
    where: { id: refundId, organizationId: ctx.organizationId },
    include: { tickets: { select: { ticketId: true } } },
  });
  if (!refund) throw new AppError("NOT_FOUND", "Reembolso não encontrado.");
  return refund;
}

/** Aprova um pedido do comprador: anula os bilhetes e envia ao provider. */
export async function approveRefundRequest(
  db: PrismaClient,
  ctx: AuthContext,
  resolveGateway: GatewayResolver,
  refundId: string,
): Promise<{ status: RefundStatus }> {
  assertCan(ctx, "finance.refund");
  const preview = await loadRefundForOrg(db, ctx, refundId);
  const payment = await db.payment.findUniqueOrThrow({ where: { id: preview.paymentId } });
  resolveGateway(payment.provider);

  try {
    await db.$transaction(async (tx) => {
      await lockPaymentAndOrder(tx, preview.paymentId, preview.orderId);
      const refund = await loadRefundForOrg(tx, ctx, refundId);
      if (refund.status !== "REQUESTED") throw new AppError("CONFLICT", "Este pedido já foi decidido.");
      const updated = await tx.refund.updateMany({
        where: { id: refund.id, status: "REQUESTED" },
        data: { status: "PROCESSING", decidedByUserId: ctx.userId, decidedAt: new Date() },
      });
      if (updated.count !== 1) throw new AppError("CONFLICT", "Este pedido já foi decidido.");
      await voidTickets(tx, refund.orderId, refund.tickets.map((t) => t.ticketId));
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "refund.approved",
        entityType: "Refund",
        entityId: refund.id,
        metadata: { orderId: refund.orderId, amountMinor: refund.amountMinor.toString(), tickets: refund.tickets.length },
      });
      await enqueueOutbox(tx, {
        organizationId: ctx.organizationId,
        topic: "refund.approved",
        payload: { refundId: refund.id, eventId: refund.eventId },
      });
    });
  } catch (error) {
    if (error instanceof AppError && error.message.startsWith("Um dos bilhetes")) {
      throw new AppError(
        "CONFLICT",
        "Um dos bilhetes deste pedido já deu entrada ou foi reembolsado. Recuse o pedido ou crie um reembolso só dos bilhetes restantes.",
      );
    }
    mapWriteError(error);
  }
  return { status: await dispatchRefund(db, resolveGateway, refundId) };
}

const rejectSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(REFUND_REASON_MIN, `Explique ao comprador o motivo (pelo menos ${REFUND_REASON_MIN} caracteres).`)
    .max(REJECTION_REASON_MAX, `Máximo de ${REJECTION_REASON_MAX} caracteres.`),
});

/** Recusa um pedido do comprador. O motivo fica visível na página do pedido. */
export async function rejectRefundRequest(
  db: PrismaClient,
  ctx: AuthContext,
  refundId: string,
  raw: { reason: unknown },
): Promise<void> {
  assertCan(ctx, "finance.refund");
  const { reason } = parseOrThrow(rejectSchema, raw);
  await db.$transaction(async (tx) => {
    const refund = await loadRefundForOrg(tx, ctx, refundId);
    const updated = await tx.refund.updateMany({
      where: { id: refund.id, status: "REQUESTED" },
      data: { status: "REJECTED", rejectionReason: reason, decidedByUserId: ctx.userId, decidedAt: new Date() },
    });
    if (updated.count !== 1) throw new AppError("CONFLICT", "Este pedido já foi decidido.");
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "refund.rejected",
      entityType: "Refund",
      entityId: refund.id,
      metadata: { orderId: refund.orderId },
    });
    await enqueueOutbox(tx, {
      organizationId: ctx.organizationId,
      topic: "refund.rejected",
      payload: { refundId: refund.id, eventId: refund.eventId },
    });
    await queueRefundEmail(tx, refund.id, "REJECTED");
  });
}

/** Volta a enviar ao provider um reembolso falhado ou parado (mesma chave de idempotência). */
export async function retryRefund(
  db: PrismaClient,
  ctx: AuthContext,
  resolveGateway: GatewayResolver,
  refundId: string,
  now = new Date(),
): Promise<{ status: RefundStatus }> {
  assertCan(ctx, "finance.refund");
  const refund = await loadRefundForOrg(db, ctx, refundId);
  if (!isRetryable(refund, now)) throw new AppError("CONFLICT", "Este reembolso não pode ser repetido agora.");
  await recordAudit(db, {
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    action: "refund.retried",
    entityType: "Refund",
    entityId: refund.id,
  });
  return { status: await dispatchRefund(db, resolveGateway, refund.id) };
}

export function isRetryable(
  refund: { status: RefundStatus; providerReference: string | null; updatedAt: Date },
  now = new Date(),
): boolean {
  if (refund.status === "FAILED") return true;
  return (
    refund.status === "PROCESSING" &&
    refund.providerReference === null &&
    now.getTime() - refund.updatedAt.getTime() >= REFUND_STUCK_AFTER_MS
  );
}

/* ------------------------------------------------------------------ provider */

/**
 * Envia o reembolso ao provider e aplica a resposta. Chamado fora de qualquer transação:
 * se o processo cair a meio, o reembolso fica PROCESSING sem referência e pode ser repetido
 * (a chave de idempotência impede uma devolução em duplicado no provider).
 */
async function dispatchRefund(db: PrismaClient, resolveGateway: GatewayResolver, refundId: string): Promise<RefundStatus> {
  const claimed = await db.refund.updateMany({
    where: { id: refundId, status: { in: ["PROCESSING", "FAILED"] } },
    data: { status: "PROCESSING", attempts: { increment: 1 }, failureReason: null },
  });
  const refund = await db.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true } });
  if (claimed.count !== 1) return refund.status;

  let result;
  try {
    const gateway = resolveGateway(refund.payment.provider);
    result = await gateway.refund({
      refundId: refund.id,
      idempotencyKey: refund.id,
      paymentProviderReference: refund.payment.providerReference ?? "",
      amount: money(refund.amountMinor, refund.currency as CurrencyCode),
      reason: refund.reason,
    });
  } catch (error) {
    logger.warn("refund.dispatch_failed", { refundId, error });
    result = {
      providerReference: null,
      status: "FAILED" as const,
      failureReason: error instanceof AppError ? error.message : "Sem resposta do processador de pagamentos.",
    };
  }

  if (result.status === "SUCCEEDED") {
    await db.$transaction((tx) => settleRefund(tx, refund.id, result.providerReference));
    return "SUCCEEDED";
  }
  if (result.status === "PENDING") {
    await db.refund.update({ where: { id: refund.id }, data: { providerReference: result.providerReference } });
    return "PROCESSING";
  }
  await db.$transaction(async (tx) => {
    await tx.refund.updateMany({
      where: { id: refund.id, status: "PROCESSING" },
      data: {
        status: "FAILED",
        failureReason: (result.failureReason ?? "Recusado pelo processador.").slice(0, 200),
        ...(result.providerReference ? { providerReference: result.providerReference } : {}),
      },
    });
    await recordAudit(tx, {
      organizationId: refund.organizationId,
      action: "refund.failed",
      entityType: "Refund",
      entityId: refund.id,
    });
  });
  return "FAILED";
}

/**
 * Confirmação do provider: estorno no ledger, estado do pagamento e do pedido. Idempotente
 * (o lock da linha e a unicidade do ledger impedem lançamentos em duplicado).
 */
async function settleRefund(tx: Tx, refundId: string, providerReference: string | null): Promise<"SUCCEEDED" | "ALREADY_PROCESSED"> {
  await tx.$queryRaw`SELECT id FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
  const refund = await tx.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true, order: true } });
  if (refund.status === "SUCCEEDED") return "ALREADY_PROCESSED";
  if (refund.status !== "PROCESSING" && refund.status !== "FAILED") {
    throw new Error(`Reembolso ${refundId} em estado ${refund.status} não pode ser confirmado`);
  }
  const now = new Date();
  await tx.refund.update({
    where: { id: refund.id },
    data: { status: "SUCCEEDED", completedAt: now, failureReason: null, ...(providerReference ? { providerReference } : {}) },
  });
  await tx.ledgerEntry.create({
    data: {
      organizationId: refund.organizationId,
      type: "REFUND",
      amountMinor: -refund.amountMinor,
      currency: refund.currency,
      referenceType: "Refund",
      referenceId: refund.id,
      description: `Reembolso do pedido ${refund.order.publicCode}`,
    },
  });
  const refunded = await tx.refund.aggregate({
    where: { paymentId: refund.paymentId, status: "SUCCEEDED" },
    _sum: { amountMinor: true },
  });
  const settled = settledRefundStatus(refund.payment.amountMinor, refunded._sum.amountMinor ?? 0n);
  await tx.payment.update({ where: { id: refund.paymentId }, data: { status: settled } });
  await tx.order.updateMany({
    where: { id: refund.orderId, status: { in: [...REFUNDABLE_ORDER_STATUSES] } },
    data: { status: settled },
  });
  await recordAudit(tx, {
    organizationId: refund.organizationId,
    action: "refund.succeeded",
    entityType: "Refund",
    entityId: refund.id,
    metadata: { orderId: refund.orderId, amountMinor: refund.amountMinor.toString(), paymentStatus: settled },
  });
  await enqueueOutbox(tx, {
    organizationId: refund.organizationId,
    topic: "refund.succeeded",
    payload: { refundId: refund.id, eventId: refund.eventId },
  });
  await queueRefundEmail(tx, refund.id, "SUCCEEDED");
  return "SUCCEEDED";
}

export type RefundEventOutcome = "REFUND_SUCCEEDED" | "REFUND_FAILED" | "REFUND_REVIEW" | "ALREADY_PROCESSED";

/** Webhook `refund.succeeded` / `refund.failed` de um provider assíncrono (já verificado). */
export async function applyRefundEvent(
  db: PrismaClient,
  provider: PaymentProvider,
  event: VerifiedWebhookEvent,
): Promise<RefundEventOutcome> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE p.provider = ${provider}::"PaymentProvider" AND r.provider_reference = ${event.providerReference}
       FOR UPDATE OF r`;
    if (rows.length !== 1) throw new AppError("NOT_FOUND", "Reembolso desconhecido para esta referência.");
    const refund = await tx.refund.findUniqueOrThrow({ where: { id: rows[0].id } });
    if (refund.status === "SUCCEEDED") return "ALREADY_PROCESSED";

    if (event.amountMinor !== refund.amountMinor || event.currency !== refund.currency) {
      await recordAudit(tx, {
        organizationId: refund.organizationId,
        action: "refund.amount_mismatch",
        entityType: "Refund",
        entityId: refund.id,
        metadata: { expected: refund.amountMinor.toString(), received: event.amountMinor.toString() },
      });
      await tx.refund.update({ where: { id: refund.id }, data: { failureReason: "Montante divergente na confirmação do processador" } });
      logger.warn("refund.amount_mismatch", { refundId: refund.id });
      return "REFUND_REVIEW";
    }

    if (event.type === "refund.succeeded") {
      await settleRefund(tx, refund.id, event.providerReference);
      return "REFUND_SUCCEEDED";
    }
    if (refund.status !== "PROCESSING") return "ALREADY_PROCESSED";
    await tx.refund.update({
      where: { id: refund.id },
      data: { status: "FAILED", failureReason: (event.failureReason ?? "Recusado pelo processador.").slice(0, 200) },
    });
    await recordAudit(tx, {
      organizationId: refund.organizationId,
      action: "refund.failed",
      entityType: "Refund",
      entityId: refund.id,
    });
    return "REFUND_FAILED";
  });
}

/* ------------------------------------------------------------------ listagens */

const listInclude = {
  order: { select: { id: true, publicCode: true, buyerName: true, buyerEmail: true } },
  event: { select: { title: true, timezone: true } },
  requestedBy: { select: { name: true } },
  decidedBy: { select: { name: true } },
  _count: { select: { tickets: true } },
} satisfies Prisma.RefundInclude;

export type RefundListRow = Prisma.RefundGetPayload<{ include: typeof listInclude }>;

/** Painel de reembolsos da organização: fila de pedidos, falhas e histórico. */
export async function getRefundsOverview(db: PrismaClient, ctx: AuthContext, opts: { page?: number } = {}) {
  assertCan(ctx, "finance.refund");
  const org = { organizationId: ctx.organizationId };
  const take = 20;
  const page = Math.max(1, Math.min(opts.page ?? 1, 1_000));
  const [queue, attention, history, total, totals] = await Promise.all([
    db.refund.findMany({ where: { ...org, status: "REQUESTED" }, orderBy: { createdAt: "asc" }, take: 50, include: listInclude }),
    db.refund.findMany({
      where: { ...org, status: { in: ["FAILED", "PROCESSING"] } },
      orderBy: { updatedAt: "asc" },
      take: 50,
      include: listInclude,
    }),
    db.refund.findMany({
      where: { ...org, status: { in: ["SUCCEEDED", "REJECTED"] } },
      orderBy: { updatedAt: "desc" },
      take,
      skip: (page - 1) * take,
      include: listInclude,
    }),
    db.refund.count({ where: { ...org, status: { in: ["SUCCEEDED", "REJECTED"] } } }),
    db.refund.groupBy({ by: ["currency"], where: { ...org, status: "SUCCEEDED" }, _sum: { amountMinor: true }, _count: { _all: true } }),
  ]);
  return {
    queue,
    attention,
    history,
    page,
    pages: Math.max(1, Math.ceil(total / take)),
    totals: totals.map((t) => ({ currency: t.currency as CurrencyCode, amountMinor: t._sum.amountMinor ?? 0n, count: t._count._all })),
  };
}

/** Procura de pedidos por código, email ou nome do comprador (para iniciar um reembolso). */
export async function searchOrdersForRefund(db: PrismaClient, ctx: AuthContext, rawQuery: string) {
  assertCan(ctx, "order.read");
  const q = rawQuery.trim().slice(0, 80);
  if (q.length < 3) return [];
  return db.order.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "PAYMENT_REVIEW"] },
      OR: [
        { publicCode: { equals: q.toUpperCase() } },
        { buyerEmail: { contains: q, mode: "insensitive" } },
        { buyerName: { contains: q, mode: "insensitive" } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      publicCode: true,
      buyerName: true,
      buyerEmail: true,
      totalMinor: true,
      currency: true,
      status: true,
      createdAt: true,
      event: { select: { title: true } },
    },
  });
}
