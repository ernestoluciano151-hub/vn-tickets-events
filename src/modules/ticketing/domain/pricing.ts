import { type CurrencyCode, type Money, money, multiplyMoney, sumMoney } from "@/shared/domain/money";
import { type CouponTerms, computeDiscount } from "./coupons";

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
  /** Subtotal das linhas abrangidas pelo cupão (0 sem cupão). */
  eligibleSubtotal: Money;
  total: Money;
}

/**
 * Calcula o snapshot de preços do pedido. Todas as linhas têm de estar na moeda do evento.
 * Com cupão, o desconto incide sobre as linhas abrangidas (ver `computeDiscount`).
 */
export function priceOrder(currency: CurrencyCode, lines: readonly CartLine[], coupon?: CouponTerms): OrderPricing {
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
  const { discountMinor, eligibleSubtotalMinor } = coupon
    ? computeDiscount(
        priced.map((l) => ({ batchId: l.batchId, lineTotalMinor: l.lineTotal.amountMinor })),
        coupon,
      )
    : { discountMinor: 0n, eligibleSubtotalMinor: 0n };
  return {
    currency,
    lines: priced,
    subtotal,
    discount: money(discountMinor, currency),
    eligibleSubtotal: money(eligibleSubtotalMinor, currency),
    total: money(subtotal.amountMinor - discountMinor, currency),
  };
}
