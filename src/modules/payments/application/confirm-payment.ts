import type { Payment, PrismaClient } from "@prisma/client";
import { queueOrderTicketsEmail } from "@/modules/notifications/application/emails";
import { AppError } from "@/shared/domain/errors";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import type { Tx } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import { reclaimCouponUse } from "@/modules/ticketing/application/coupons";
import { CLEARED_ORIGIN } from "@/modules/ticketing/application/hold-quota";
import { issueTicketsForOrder, type QrSigner } from "@/modules/ticketing/application/issue-tickets";
import type { VerifiedWebhookEvent } from "../domain/gateway";

export type ConfirmationOutcome =
  | "PAID"
  | "ALREADY_PROCESSED"
  | "PAYMENT_REVIEW"
  | "FAILED_RECORDED";

/**
 * Aplica um evento de pagamento confirmado pelo provider (server-to-server).
 * Transacional e idempotente:
 *  - bloqueia a linha do pagamento (FOR UPDATE);
 *  - valida montante e moeda contra o snapshot do pedido;
 *  - PENDING_PAYMENT → PAID converte reserva em venda;
 *  - pedido já expirado: tenta recuperar stock; se não houver, PAYMENT_REVIEW (reembolso manual);
 *  - emite bilhetes, regista ledger, auditoria e outbox.
 */
export async function applyPaymentEvent(
  db: PrismaClient,
  provider: Payment["provider"],
  event: VerifiedWebhookEvent,
  sign: QrSigner,
): Promise<ConfirmationOutcome> {
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM payments
       WHERE provider = ${provider}::"PaymentProvider" AND provider_reference = ${event.providerReference}
       FOR UPDATE`;
    if (locked.length !== 1) {
      throw new AppError("NOT_FOUND", "Pagamento desconhecido para esta referência.");
    }
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: locked[0].id }, include: { order: true } });

    if (event.type !== "payment.succeeded" && event.type !== "payment.failed") {
      throw new Error(`Evento ${event.type} não é um evento de pagamento`);
    }
    if (event.type === "payment.failed") {
      if (payment.status !== "PENDING") return "ALREADY_PROCESSED";
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED", failureReason: event.failureReason?.slice(0, 200) ?? "Recusado pelo provider" },
      });
      // A reserva mantém-se até expirar, permitindo nova tentativa dentro da janela.
      await recordAudit(tx, {
        organizationId: payment.organizationId,
        action: "payment.failed",
        entityType: "Payment",
        entityId: payment.id,
      });
      return "FAILED_RECORDED";
    }

    // Um pagamento já reembolsado (total ou parcialmente) também já foi confirmado: um reenvio do
    // webhook de sucesso não pode voltar a emitir bilhetes nem a lançar a venda no ledger.
    if (payment.status === "SUCCEEDED" || payment.status === "PARTIALLY_REFUNDED" || payment.status === "REFUNDED") {
      return "ALREADY_PROCESSED";
    }

    if (event.amountMinor !== payment.amountMinor || event.currency !== payment.currency) {
      await tx.payment.update({
        where: { id: payment.id },
        data: { failureReason: "Montante/moeda divergente do pedido" },
      });
      await tx.order.update({ where: { id: payment.orderId }, data: { status: "PAYMENT_REVIEW", ...CLEARED_ORIGIN } });
      await recordAudit(tx, {
        organizationId: payment.organizationId,
        action: "payment.amount_mismatch",
        entityType: "Payment",
        entityId: payment.id,
        metadata: { expected: payment.amountMinor.toString(), received: event.amountMinor.toString() },
      });
      logger.warn("payment.amount_mismatch", { paymentId: payment.id });
      return "PAYMENT_REVIEW";
    }

    await tx.payment.update({
      where: { id: payment.id },
      data: { status: "SUCCEEDED", confirmedAt: new Date() },
    });

    const items = await tx.orderItem.findMany({ where: { orderId: payment.orderId }, orderBy: { batchId: "asc" } });
    const transitioned = await tx.order.updateMany({
      where: { id: payment.orderId, status: "PENDING_PAYMENT" },
      data: { status: "PAID", paidAt: new Date(), ...CLEARED_ORIGIN },
    });

    if (transitioned.count === 1) {
      for (const item of items) {
        const moved = await tx.$executeRaw`
          UPDATE ticket_batches
             SET quantity_reserved = quantity_reserved - ${item.quantity},
                 quantity_sold = quantity_sold + ${item.quantity},
                 updated_at = now()
           WHERE id = ${item.batchId}::uuid AND quantity_reserved >= ${item.quantity}`;
        if (moved !== 1) throw new Error(`Inconsistência de reserva no lote ${item.batchId}`);
      }
    } else {
      // Pagamento chegou depois da expiração/cancelamento: tentar recuperar o stock.
      const recovered = await reclaimStock(tx, items);
      if (!recovered) {
        await tx.order.update({ where: { id: payment.orderId }, data: { status: "PAYMENT_REVIEW" } });
        await recordAudit(tx, {
          organizationId: payment.organizationId,
          action: "payment.received_without_stock",
          entityType: "Order",
          entityId: payment.orderId,
        });
        logger.warn("payment.received_without_stock", { orderId: payment.orderId });
        return "PAYMENT_REVIEW";
      }
      await tx.order.update({ where: { id: payment.orderId }, data: { status: "PAID", paidAt: new Date() } });
      // A expiração devolveu a utilização do cupão; volta a contá-la. Se o limite já foi atingido
      // por outros pedidos, o preço pago mantém-se (o comprador não tem culpa) e fica auditado.
      if (payment.order.couponId && !(await reclaimCouponUse(tx, payment.order.couponId))) {
        await recordAudit(tx, {
          organizationId: payment.organizationId,
          action: "coupon.limit_exceeded_on_late_payment",
          entityType: "DiscountCoupon",
          entityId: payment.order.couponId,
          metadata: { orderId: payment.orderId, code: payment.order.couponCode },
        });
        logger.warn("coupon.limit_exceeded_on_late_payment", { orderId: payment.orderId });
      }
    }

    const issued = await issueTicketsForOrder(tx, payment.orderId, sign);
    await tx.ledgerEntry.create({
      data: {
        organizationId: payment.organizationId,
        type: "ORDER_PAYMENT",
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        referenceType: "Payment",
        referenceId: payment.id,
        description: `Pagamento do pedido ${payment.order.publicCode}`,
      },
    });
    await recordAudit(tx, {
      organizationId: payment.organizationId,
      action: "order.paid",
      entityType: "Order",
      entityId: payment.orderId,
      metadata: { ticketsIssued: issued, provider },
    });
    await enqueueOutbox(tx, {
      organizationId: payment.organizationId,
      topic: "order.paid",
      payload: { orderId: payment.orderId, eventId: payment.order.eventId, tickets: issued },
    });
    await queueOrderTicketsEmail(tx, payment.orderId);
    return "PAID";
  });
}

async function reclaimStock(tx: Tx, items: { batchId: string; quantity: number }[]): Promise<boolean> {
  // Bloqueia os lotes por ordem para verificar disponibilidade antes de alterar.
  for (const item of items) {
    const rows = await tx.$queryRaw<{ available: number }[]>`
      SELECT (quantity_total - quantity_sold - quantity_reserved)::int AS available
        FROM ticket_batches WHERE id = ${item.batchId}::uuid FOR UPDATE`;
    if (!rows[0] || rows[0].available < item.quantity) return false;
  }
  for (const item of items) {
    await tx.$executeRaw`
      UPDATE ticket_batches SET quantity_sold = quantity_sold + ${item.quantity}, updated_at = now()
       WHERE id = ${item.batchId}::uuid`;
  }
  return true;
}
