import type { PrismaClient } from "@prisma/client";
import { assertOrganizationCanSell } from "@/modules/subscriptions/application/subscriptions";
import { z } from "zod";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { publicCode } from "@/shared/infrastructure/crypto";
import { logger } from "@/shared/infrastructure/logger";
import type { PaymentGateway } from "@/modules/payments/domain/gateway";
import { priceOrder } from "../domain/pricing";
import { type ResolvedCoupon, reserveCouponUse, resolveCoupon } from "./coupons";
import { assertHoldQuota, type BuyerOrigin, CLEARED_ORIGIN, hashOrigin } from "./hold-quota";
import { releaseOrderHolds } from "./holds";
import { orderAccessToken } from "./order-access";
import { releaseExpiredReservations } from "./reservations";

export const MAX_TICKETS_PER_ORDER = 20;

export const checkoutSchema = z.object({
  eventSlug: z.string().regex(/^[a-z0-9-]{1,80}$/),
  idempotencyKey: z.uuid("Pedido inválido — recarregue a página"),
  buyerName: z.string().trim().min(2, "Indique o nome").max(120),
  buyerEmail: z.email("Email inválido").trim().toLowerCase().max(254),
  buyerTaxId: z
    .string()
    .trim()
    .max(20)
    .regex(/^[A-Za-z0-9]*$/, "NIF inválido")
    .optional()
    .transform((v) => v || undefined),
  items: z
    .array(z.object({ batchId: z.uuid(), quantity: z.number().int().min(0).max(MAX_TICKETS_PER_ORDER) }))
    .max(20),
  couponCode: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => v || undefined),
});
export type CheckoutInput = z.input<typeof checkoutSchema>;

export interface CheckoutDeps {
  gateway: PaymentGateway;
  reservationMinutes: number;
  orderAccessSecret: string;
  /** De onde vem o pedido, para limitar as reservas por pagar (ADR-0023). `null`: sem origem conhecida. */
  origin: BuyerOrigin | null;
  now?: () => Date;
}

export interface CheckoutResult {
  orderId: string;
  orderCode: string;
  accessToken: string;
  redirectUrl: string;
}

/**
 * Inicia uma compra:
 *  1. Idempotência pela `idempotencyKey` do formulário.
 *  2. Reserva de stock com UPDATE condicional (impede overselling sob concorrência).
 *     e limite de reservas por pagar por email, sessão e IP.
 *  3. Cupão (opcional): utilização reservada com UPDATE condicional na mesma transação.
 *  4. Pedido + linhas com snapshot de preço/moeda + pagamento PENDING, na mesma transação.
 *  5. Criação do checkout no provider FORA da transação (sem chamadas externas com locks).
 * O pedido só passa a PAID através de confirmação server-to-server (webhook).
 */
export async function startCheckout(db: PrismaClient, raw: unknown, deps: CheckoutDeps): Promise<CheckoutResult> {
  const input = parseOrThrow(checkoutSchema, raw);
  const now = deps.now?.() ?? new Date();

  const existing = await db.order.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    include: { payments: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (existing) return resumeExisting(existing, deps);

  const wanted = input.items.filter((i) => i.quantity > 0);
  if (wanted.length === 0) throw new AppError("VALIDATION", "Selecione pelo menos um bilhete.");
  const totalQty = wanted.reduce((a, i) => a + i.quantity, 0);
  if (totalQty > MAX_TICKETS_PER_ORDER) {
    throw new AppError("VALIDATION", `Máximo de ${MAX_TICKETS_PER_ORDER} bilhetes por pedido.`);
  }
  if (new Set(wanted.map((i) => i.batchId)).size !== wanted.length) {
    throw new AppError("VALIDATION", "Lote repetido no pedido.");
  }

  const event = await db.event.findFirst({ where: { slug: input.eventSlug, status: "PUBLISHED" } });
  if (!event || event.endsAt <= now) throw new AppError("NOT_FOUND", "Evento indisponível para venda.");
  // Sem plano em vigor (experimental terminado, subscrição terminada ou suspensão): vendas fechadas (ADR-0017).
  await assertOrganizationCanSell(db, event.organizationId, now);

  // Liberta reservas expiradas deste evento antes de reservar (best-effort).
  await releaseExpiredReservations(db, { eventId: event.id, limit: 50, now });

  const batches = await db.ticketBatch.findMany({
    where: { id: { in: wanted.map((i) => i.batchId) }, eventId: event.id },
  });
  const lines = wanted.map((item) => {
    const batch = batches.find((b) => b.id === item.batchId);
    if (!batch) throw new AppError("VALIDATION", "Lote inválido para este evento.");
    if (batch.status !== "ON_SALE") throw new AppError("CONFLICT", `O lote "${batch.name}" não está à venda.`);
    if (batch.salesStartAt && batch.salesStartAt > now) throw new AppError("CONFLICT", `As vendas do lote "${batch.name}" ainda não abriram.`);
    if (batch.salesEndAt && batch.salesEndAt <= now) throw new AppError("CONFLICT", `As vendas do lote "${batch.name}" terminaram.`);
    if (item.quantity > batch.maxPerOrder) {
      throw new AppError("VALIDATION", `Máximo de ${batch.maxPerOrder} bilhetes do lote "${batch.name}" por pedido.`);
    }
    return { batch, quantity: item.quantity };
  });
  let coupon: ResolvedCoupon | undefined;
  if (input.couponCode) coupon = await resolveCoupon(db, event.id, input.couponCode, now);

  const pricing = priceOrder(event.currency, lines, coupon);
  if (coupon && pricing.discount.amountMinor <= 0n) {
    const message = "O cupão não se aplica aos bilhetes selecionados.";
    throw new AppError("VALIDATION", message, { couponCode: message });
  }
  if (pricing.total.amountMinor <= 0n) {
    // Pedidos gratuitos precisam de um fluxo sem pagamento, que ainda não existe.
    const message = coupon
      ? "O desconto cobre o valor total do pedido; acrescente bilhetes ou use outro cupão."
      : "Total inválido.";
    throw new AppError("VALIDATION", message, coupon ? { couponCode: message } : undefined);
  }

  const reservationExpiresAt = new Date(now.getTime() + deps.reservationMinutes * 60_000);
  const orderCode = publicCode("VN", 2, 4);
  const origin = hashOrigin(deps.orderAccessSecret, event.id, deps.origin);

  const { orderId, paymentId } = await db.$transaction(async (tx) => {
    // Ordenar por ID evita deadlocks entre pedidos concorrentes com vários lotes.
    for (const line of [...lines].sort((a, b) => a.batch.id.localeCompare(b.batch.id))) {
      const updated = await tx.$executeRaw`
        UPDATE ticket_batches
           SET quantity_reserved = quantity_reserved + ${line.quantity}, updated_at = now()
         WHERE id = ${line.batch.id}::uuid
           AND status = 'ON_SALE'
           AND quantity_sold + quantity_reserved + ${line.quantity} <= quantity_total`;
      if (updated !== 1) {
        throw new AppError("SOLD_OUT", `Já não há bilhetes suficientes no lote "${line.batch.name}".`);
      }
    }
    // Depois do UPDATE: a linha do lote está bloqueada, por isso compras simultâneas contam-se umas às outras.
    await assertHoldQuota(tx, { eventId: event.id, buyerEmail: input.buyerEmail, origin, lines, now });
    // Reserva a utilização do cupão na mesma transação: se falhar, os lugares também não ficam presos.
    if (coupon) await reserveCouponUse(tx, coupon.id, now);
    const order = await tx.order.create({
      data: {
        organizationId: event.organizationId,
        eventId: event.id,
        publicCode: orderCode,
        idempotencyKey: input.idempotencyKey,
        buyerName: input.buyerName,
        buyerEmail: input.buyerEmail,
        buyerTaxId: input.buyerTaxId,
        currency: pricing.currency,
        subtotalMinor: pricing.subtotal.amountMinor,
        discountMinor: pricing.discount.amountMinor,
        couponId: coupon?.id,
        couponCode: coupon?.code,
        totalMinor: pricing.total.amountMinor,
        reservationExpiresAt,
        ...origin,
        items: {
          create: pricing.lines.map((l) => ({
            batchId: l.batchId,
            batchNameSnapshot: l.batchNameSnapshot,
            unitPriceMinor: l.unitPrice.amountMinor,
            currency: l.unitPrice.currency,
            quantity: l.quantity,
            lineTotalMinor: l.lineTotal.amountMinor,
          })),
        },
      },
    });
    const payment = await tx.payment.create({
      data: {
        organizationId: event.organizationId,
        orderId: order.id,
        provider: deps.gateway.provider,
        idempotencyKey: `checkout:${input.idempotencyKey}`,
        amountMinor: pricing.total.amountMinor,
        currency: pricing.currency,
      },
    });
    return { orderId: order.id, paymentId: payment.id };
  });

  let redirectUrl: string;
  try {
    const checkout = await deps.gateway.createCheckout({
      paymentId,
      orderPublicCode: orderCode,
      amount: pricing.total,
      description: `${event.title} — pedido ${orderCode}`,
    });
    await db.payment.update({ where: { id: paymentId }, data: { providerReference: checkout.providerReference } });
    redirectUrl = checkout.redirectUrl;
  } catch (error) {
    logger.error("checkout.provider_failed", { orderId, paymentId, error });
    await cancelPendingOrder(db, orderId, "Falha ao iniciar pagamento");
    throw new AppError("UNAVAILABLE", "O serviço de pagamento está temporariamente indisponível. Tente novamente.");
  }

  return { orderId, orderCode, accessToken: orderAccessToken(deps.orderAccessSecret, orderId), redirectUrl };
}

async function resumeExisting(
  order: { id: string; publicCode: string; status: string; payments: { id: string; status: string }[] },
  deps: CheckoutDeps,
): Promise<CheckoutResult> {
  const accessToken = orderAccessToken(deps.orderAccessSecret, order.id);
  const payment = order.payments[0];
  const redirectUrl =
    order.status === "PENDING_PAYMENT" && payment?.status === "PENDING"
      ? `/pagamento-simulado/${payment.id}`
      : `/pedido/${order.publicCode}`;
  // Só o gateway simulado usa este URL; providers reais terão o seu próprio "resume".
  return {
    orderId: order.id,
    orderCode: order.publicCode,
    accessToken,
    redirectUrl: deps.gateway.provider === "MOCK" ? redirectUrl : `/pedido/${order.publicCode}`,
  };
}

/** Cancela um pedido pendente e liberta a reserva e o cupão (condicional e idempotente). */
export async function cancelPendingOrder(db: PrismaClient, orderId: string, reason: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, status: "PENDING_PAYMENT" },
      data: { status: "CANCELLED", ...CLEARED_ORIGIN },
    });
    if (count !== 1) return false;
    await releaseOrderHolds(tx, orderId);
    await tx.payment.updateMany({
      where: { orderId, status: "PENDING" },
      data: { status: "CANCELLED", failureReason: reason.slice(0, 200) },
    });
    return true;
  });
}
