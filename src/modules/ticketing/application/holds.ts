import type { Tx } from "@/shared/infrastructure/db";
import { releaseCouponUse } from "./coupons";

/**
 * Liberta o que um pedido pendente tinha reservado: lugares nos lotes e, se houver, a utilização do cupão.
 * Chamar só depois de a transição PENDING_PAYMENT → EXPIRED/CANCELLED ter sido feita nesta transação.
 */
export async function releaseOrderHolds(tx: Tx, orderId: string): Promise<void> {
  const items = await tx.orderItem.findMany({ where: { orderId }, orderBy: { batchId: "asc" } });
  for (const item of items) {
    await tx.$executeRaw`
      UPDATE ticket_batches SET quantity_reserved = quantity_reserved - ${item.quantity}, updated_at = now()
       WHERE id = ${item.batchId}::uuid AND quantity_reserved >= ${item.quantity}`;
  }
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { couponId: true } });
  if (order?.couponId) await releaseCouponUse(tx, order.couponId);
}
