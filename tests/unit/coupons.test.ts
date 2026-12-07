import { describe, expect, it } from "vitest";
import {
  computeDiscount,
  formatCouponValue,
  formatPercent,
  normalizeCouponCode,
  parsePercentToBasisPoints,
} from "@/modules/ticketing/domain/coupons";
import { priceOrder } from "@/modules/ticketing/domain/pricing";
import { utcToZonedLocal, zonedLocalToUtc } from "@/shared/domain/time";

const lines = [
  { batchId: "geral", lineTotalMinor: 9_500n * 3n },
  { batchId: "vip", lineTotalMinor: 25_000n },
];

describe("cupões — regras puras", () => {
  it("normaliza o código e recusa formatos inválidos", () => {
    expect(normalizeCouponCode("  early-20 ")).toBe("EARLY-20");
    expect(normalizeCouponCode("ab")).toBeNull();
    expect(normalizeCouponCode("com espaço")).toBeNull();
    expect(normalizeCouponCode("x".repeat(31))).toBeNull();
  });

  it("percentagem sobre todo o pedido, arredondada para baixo", () => {
    // 53 500 × 12,5% = 6 687,5 → 6 687
    expect(computeDiscount(lines, { type: "PERCENTAGE", value: 1250n, batchIds: [] })).toEqual({
      eligibleSubtotalMinor: 53_500n,
      discountMinor: 6_687n,
    });
  });

  it("só as linhas dos lotes abrangidos contam", () => {
    expect(computeDiscount(lines, { type: "PERCENTAGE", value: 2000n, batchIds: ["vip"] }).discountMinor).toBe(5_000n);
    expect(computeDiscount(lines, { type: "PERCENTAGE", value: 2000n, batchIds: ["outro"] })).toEqual({
      eligibleSubtotalMinor: 0n,
      discountMinor: 0n,
    });
  });

  it("valor fixo aplica-se uma vez e nunca passa o subtotal abrangido", () => {
    expect(computeDiscount(lines, { type: "FIXED_AMOUNT", value: 1_000n, batchIds: [] }).discountMinor).toBe(1_000n);
    expect(computeDiscount(lines, { type: "FIXED_AMOUNT", value: 99_999n, batchIds: ["vip"] }).discountMinor).toBe(25_000n);
  });

  it("recusa valores fora dos limites", () => {
    expect(() => computeDiscount(lines, { type: "PERCENTAGE", value: 10_000n, batchIds: [] })).toThrow();
    expect(() => computeDiscount(lines, { type: "FIXED_AMOUNT", value: 0n, batchIds: [] })).toThrow();
  });

  it("percentagem escrita pelo organizador → pontos-base, sem float", () => {
    expect(parsePercentToBasisPoints("20")).toBe(2000n);
    expect(parsePercentToBasisPoints("12,5")).toBe(1250n);
    expect(parsePercentToBasisPoints("0.01")).toBe(1n);
    expect(parsePercentToBasisPoints("99,99 %")).toBe(9999n);
    for (const bad of ["0", "100", "12,345", "abc", "-5", ""]) expect(parsePercentToBasisPoints(bad)).toBeNull();
  });

  it("formata o benefício", () => {
    expect(formatPercent(2000n)).toBe("20%");
    expect(formatPercent(1250n)).toBe("12,5%");
    expect(formatPercent(1n)).toBe("0,01%");
    expect(formatCouponValue("FIXED_AMOUNT", 500n, "EUR")).toMatch(/5,00\s?€/);
  });

  it("priceOrder com cupão: total = subtotal − desconto", () => {
    const p = priceOrder(
      "EUR",
      [
        { batch: { id: "geral", name: "Geral", currency: "EUR", priceMinor: 9_500n }, quantity: 2 },
        { batch: { id: "vip", name: "VIP", currency: "EUR", priceMinor: 25_000n }, quantity: 1 },
      ],
      { type: "PERCENTAGE", value: 1000n, batchIds: ["geral"] },
    );
    expect(p.subtotal.amountMinor).toBe(44_000n);
    expect(p.eligibleSubtotal.amountMinor).toBe(19_000n);
    expect(p.discount.amountMinor).toBe(1_900n);
    expect(p.total.amountMinor).toBe(42_100n);
  });
});

describe("datas locais", () => {
  it("utcToZonedLocal é o inverso de zonedLocalToUtc (incl. horário de verão)", () => {
    for (const [local, tz] of [
      ["2030-07-15T21:30", "Europe/Lisbon"],
      ["2030-01-15T09:05", "Atlantic/Azores"],
      ["2030-03-01T00:00", "Africa/Luanda"],
    ] as const) {
      expect(utcToZonedLocal(zonedLocalToUtc(local, tz), tz)).toBe(local);
    }
  });
});
