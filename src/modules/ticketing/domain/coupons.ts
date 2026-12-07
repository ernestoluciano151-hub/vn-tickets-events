import { type CurrencyCode, formatMoney, money } from "@/shared/domain/money";

/** Regras puras de cupões de desconto (sem I/O; usadas no servidor e na pré-visualização do checkout). */

export const COUPON_CODE_PATTERN = /^[A-Z0-9-]{3,30}$/;
export const BASIS_POINTS = 10_000n;
/** 99,99%: um cupão de 100% daria pedidos gratuitos, que ainda não têm fluxo próprio. */
export const MAX_PERCENT_BASIS_POINTS = 9_999n;

export type CouponType = "PERCENTAGE" | "FIXED_AMOUNT";

export interface CouponTerms {
  type: CouponType;
  /** PERCENTAGE: pontos-base (1250 = 12,5%). FIXED_AMOUNT: unidades mínimas na moeda do evento. */
  value: bigint;
  /** Lotes abrangidos; vazio = todos os lotes do evento. */
  batchIds: readonly string[];
}

export interface DiscountLine {
  batchId: string;
  lineTotalMinor: bigint;
}

export interface DiscountResult {
  /** Soma das linhas abrangidas pelo cupão. */
  eligibleSubtotalMinor: bigint;
  discountMinor: bigint;
}

/** Normaliza o que o comprador escreve ("  promo-10 " → "PROMO-10"); null se o formato não for válido. */
export function normalizeCouponCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return COUPON_CODE_PATTERN.test(code) ? code : null;
}

/**
 * Desconto de um cupão sobre as linhas do pedido.
 *  - Percentagem: aplicada ao subtotal das linhas abrangidas, arredondada para baixo
 *    (nunca se concede mais do que a percentagem anunciada).
 *  - Valor fixo: uma vez por pedido, limitado ao subtotal das linhas abrangidas.
 */
export function computeDiscount(lines: readonly DiscountLine[], coupon: CouponTerms): DiscountResult {
  const scope = coupon.batchIds.length > 0 ? new Set(coupon.batchIds) : null;
  const eligibleSubtotalMinor = lines
    .filter((l) => !scope || scope.has(l.batchId))
    .reduce((acc, l) => acc + l.lineTotalMinor, 0n);
  if (eligibleSubtotalMinor <= 0n) return { eligibleSubtotalMinor: 0n, discountMinor: 0n };

  let discountMinor: bigint;
  if (coupon.type === "PERCENTAGE") {
    if (coupon.value < 1n || coupon.value > MAX_PERCENT_BASIS_POINTS) throw new Error("Percentagem de cupão inválida");
    discountMinor = (eligibleSubtotalMinor * coupon.value) / BASIS_POINTS;
  } else {
    if (coupon.value <= 0n) throw new Error("Valor de cupão inválido");
    discountMinor = coupon.value < eligibleSubtotalMinor ? coupon.value : eligibleSubtotalMinor;
  }
  return { eligibleSubtotalMinor, discountMinor };
}

/** "12,5" / "30" / "0.5" → pontos-base, sem float. null se inválido ou fora de 0,01%–99,99%. */
export function parsePercentToBasisPoints(input: string): bigint | null {
  const normalized = input.trim().replace("%", "").trim();
  const m = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(normalized);
  if (!m) return null;
  const bp = BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  return bp >= 1n && bp <= MAX_PERCENT_BASIS_POINTS ? bp : null;
}

export function formatPercent(basisPoints: bigint): string {
  const whole = basisPoints / 100n;
  const frac = basisPoints % 100n;
  if (frac === 0n) return `${whole}%`;
  return `${whole},${frac.toString().padStart(2, "0").replace(/0$/, "")}%`;
}

/** Texto curto do benefício: "30%" ou "5,00 €". */
export function formatCouponValue(type: CouponType, value: bigint, currency: CurrencyCode): string {
  return type === "PERCENTAGE" ? formatPercent(value) : formatMoney(money(value, currency));
}
