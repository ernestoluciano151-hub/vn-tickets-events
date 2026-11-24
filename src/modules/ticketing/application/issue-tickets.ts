import { randomUUID } from "node:crypto";
import type { Tx } from "@/shared/infrastructure/db";
import { publicCode, sha256Hex } from "@/shared/infrastructure/crypto";
import type { QrPayload } from "../domain/qr-token";

export type QrSigner = (payload: QrPayload) => string;

/**
 * Emite os bilhetes de um pedido pago. Idempotente: a unicidade (order_item_id, sequence)
 * garante que reprocessar o mesmo pagamento não duplica bilhetes.
 * Deve ser chamada dentro da transação que marca o pedido como PAID.
 */
export async function issueTicketsForOrder(tx: Tx, orderId: string, sign: QrSigner): Promise<number> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { orderBy: { batchId: "asc" } } },
  });
  const rows = [];
  for (const item of order.items) {
    for (let sequence = 1; sequence <= item.quantity; sequence++) {
      const id = randomUUID();
      const token = sign({ t: id, e: order.eventId, v: 1 });
      rows.push({
        id,
        organizationId: order.organizationId,
        eventId: order.eventId,
        batchId: item.batchId,
        orderId: order.id,
        orderItemId: item.id,
        sequence,
        publicCode: publicCode("TK", 2, 4),
        holderName: order.buyerName,
        holderEmail: order.buyerEmail,
        qrTokenHash: sha256Hex(token),
        qrVersion: 1,
      });
    }
  }
  const { count } = await tx.ticket.createMany({ data: rows, skipDuplicates: true });
  return count;
}
