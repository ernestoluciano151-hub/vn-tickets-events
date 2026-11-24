import { type CurrencyCode, type Money, money, multiplyMoney, sumMoney } from "@/shared/domain/money";

export interface PricedBatch {
  id: string;
  name: string;
  currency: CurrencyCode;
  priceMinor: bigint;
}

export interface CartLine {
  batch: PricedBatch;
  quantity: number;
}

export interface PricedLine {
  batchId: string;
  batchNameSnapshot: string;
  unitPrice: Money;
  quantity: number;
  lineTotal: Money;
}

export interface OrderPricing {
  currency: CurrencyCode;
  lines: PricedLine[];
  subtotal: Money;
  discount: Money;
  total: Money;
}

/**
 * Calcula o snapshot de preços do pedido. Todas as linhas têm de estar na moeda do evento.
 * Descontos/cupões ainda não aplicados (fase 5) — `discount` é sempre 0.
 */
export function priceOrder(currency: CurrencyCode, lines: readonly CartLine[]): OrderPricing {
  if (lines.length === 0) throw new Error("O pedido não tem linhas");
  const priced = lines.map<PricedLine>(({ batch, quantity }) => {
    if (batch.currency !== currency) throw new Error("Moeda do lote diferente da moeda do evento");
    const unitPrice = money(batch.priceMinor, currency);
    return {
      batchId: batch.id,
      batchNameSnapshot: batch.name,
      unitPrice,
      quantity,
      lineTotal: multiplyMoney(unitPrice, quantity),
    };
  });
  const subtotal = sumMoney(
    priced.map((l) => l.lineTotal),
    currency,
  );
  const discount = money(0n, currency);
  return { currency, lines: priced, subtotal, discount, total: money(subtotal.amountMinor - discount.amountMinor, currency) };
}
