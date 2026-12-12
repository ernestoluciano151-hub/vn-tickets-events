/** Regras puras de reembolsos (ADR-0014). Sem I/O. */

export const REFUND_REASON_MIN = 5;
export const REFUND_REASON_MAX = 500;
export const REJECTION_REASON_MAX = 300;

/** Um processamento parado em PROCESSING sem resposta do provider pode ser repetido ao fim deste tempo. */
export const REFUND_STUCK_AFTER_MS = 2 * 60_000;

export interface PricedTicket {
  id: string;
  batchId: string;
  unitPriceMinor: bigint;
}

/**
 * Valor líquido de cada bilhete: preço do lote menos a sua parte do desconto do pedido.
 *
 * O desconto do cupão é guardado ao nível do pedido (ADR-0012) e incide só nos lotes abrangidos
 * (`eligibleBatchIds`; null = todos). Reparte-se em proporção ao preço, com arredondamento para baixo
 * e os cêntimos que sobram atribuídos aos maiores restos (empate: ordem dos bilhetes). Assim a soma
 * dos valores líquidos é exatamente o total pago e nenhum bilhete fica com valor negativo.
 * A ordem dos bilhetes tem de ser estável (lote, sequência) para o resultado ser determinístico.
 */
export function allocateNetPrices(
  tickets: readonly PricedTicket[],
  discountMinor: bigint,
  eligibleBatchIds: readonly string[] | null,
): Map<string, bigint> {
  const net = new Map<string, bigint>(tickets.map((t) => [t.id, t.unitPriceMinor]));
  if (discountMinor <= 0n) return net;

  const scope = eligibleBatchIds && eligibleBatchIds.length > 0 ? new Set(eligibleBatchIds) : null;
  const eligible = tickets
    .map((t, index) => ({ ...t, index }))
    .filter((t) => (!scope || scope.has(t.batchId)) && t.unitPriceMinor > 0n);
  const eligibleTotal = eligible.reduce((acc, t) => acc + t.unitPriceMinor, 0n);
  if (eligibleTotal <= 0n) throw new Error("Desconto sem bilhetes abrangidos");
  if (discountMinor > eligibleTotal) throw new Error("Desconto superior ao valor dos bilhetes abrangidos");

  const shares = eligible.map((t) => ({
    id: t.id,
    index: t.index,
    share: (discountMinor * t.unitPriceMinor) / eligibleTotal,
    remainder: (discountMinor * t.unitPriceMinor) % eligibleTotal,
  }));
  let leftover = discountMinor - shares.reduce((acc, s) => acc + s.share, 0n);
  const byRemainder = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const s of byRemainder) {
    if (leftover === 0n) break;
    s.share += 1n;
    leftover -= 1n;
  }
  for (const s of shares) net.set(s.id, (net.get(s.id) ?? 0n) - s.share);
  return net;
}

/** Estado do pagamento/pedido depois de um reembolso confirmado. */
export function settledRefundStatus(paidMinor: bigint, refundedMinor: bigint): "REFUNDED" | "PARTIALLY_REFUNDED" {
  if (refundedMinor <= 0n || refundedMinor > paidMinor) throw new Error("Montante reembolsado inválido");
  return refundedMinor === paidMinor ? "REFUNDED" : "PARTIALLY_REFUNDED";
}

/**
 * Política de pedidos do comprador: até ao início do evento, ou a qualquer momento se o evento
 * foi cancelado. Depois disso, só a equipa pode reembolsar.
 */
export function buyerMayRequestRefund(
  event: { status: string; startsAt: Date },
  orderStatus: string,
  now: Date,
): { allowed: true } | { allowed: false; reason: string } {
  if (orderStatus !== "PAID" && orderStatus !== "PARTIALLY_REFUNDED") {
    return { allowed: false, reason: "Este pedido não tem bilhetes reembolsáveis." };
  }
  if (event.status === "CANCELLED") return { allowed: true };
  if (now >= event.startsAt) {
    return { allowed: false, reason: "O evento já começou. Contacte o organizador para pedir um reembolso." };
  }
  return { allowed: true };
}
