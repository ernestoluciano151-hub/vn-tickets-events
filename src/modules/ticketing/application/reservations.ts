import type { PrismaClient } from "@prisma/client";
import { logger } from "@/shared/infrastructure/logger";
import { getMetrics } from "@/shared/infrastructure/metrics";
import { CLEARED_ORIGIN } from "./hold-quota";
import { releaseOrderHolds } from "./holds";

/**
 * Liberta stock (e cupões) de pedidos cuja reserva expirou sem confirmação de pagamento.
 * Cada pedido é processado na sua própria transação; a transição PENDING_PAYMENT → EXPIRED
 * é condicional, pelo que corre em segurança em paralelo com a confirmação de pagamentos.
 */
export async function releaseExpiredReservations(
  db: PrismaClient,
  opts: { limit?: number; eventId?: string; now?: Date } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const candidates = await db.order.findMany({
    where: {
      status: "PENDING_PAYMENT",
      reservationExpiresAt: { lt: now },
      ...(opts.eventId ? { eventId: opts.eventId } : {}),
    },
    select: { id: true },
    take: Math.min(opts.limit ?? 100, 500),
    orderBy: { reservationExpiresAt: "asc" },
  });

  let released = 0;
  for (const { id } of candidates) {
    try {
      const done = await db.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, status: "PENDING_PAYMENT", reservationExpiresAt: { lt: now } },
          data: { status: "EXPIRED", ...CLEARED_ORIGIN },
        });
        if (count !== 1) return false;
        await releaseOrderHolds(tx, id);
        await tx.payment.updateMany({ where: { orderId: id, status: "PENDING" }, data: { status: "CANCELLED" } });
        return true;
      });
      if (done) released++;
    } catch (error) {
      logger.error("reservations.release_failed", { orderId: id, error });
    }
  }
  if (released > 0) {
    logger.info("reservations.released", { released });
    getMetrics().reservationsReleased.inc({}, released);
  }
  return released;
}
