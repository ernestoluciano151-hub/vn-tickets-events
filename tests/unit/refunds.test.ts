import { describe, expect, it } from "vitest";
import { computeDiscount } from "@/modules/ticketing/domain/coupons";
import { allocateNetPrices, buyerMayRequestRefund, settledRefundStatus } from "@/modules/payments/domain/refunds";

const t = (id: string, batchId: string, unitPriceMinor: bigint) => ({ id, batchId, unitPriceMinor });
const sum = (m: Map<string, bigint>) => [...m.values()].reduce((a, b) => a + b, 0n);

describe("allocateNetPrices", () => {
  it("sem desconto devolve o preço de cada bilhete", () => {
    const net = allocateNetPrices([t("a", "B1", 9500n), t("b", "B1", 9500n)], 0n, null);
    expect([...net.values()]).toEqual([9500n, 9500n]);
  });

  it("reparte o desconto em proporção e a soma é exatamente o total pago", () => {
    // 3 bilhetes de 10,00 com 10,00 de desconto: 3,34 + 3,33 + 3,33 (o primeiro empate fica com o cêntimo).
    const net = allocateNetPrices([t("a", "B1", 1000n), t("b", "B1", 1000n), t("c", "B1", 1000n)], 1000n, null);
    expect(net.get("a")).toBe(666n);
    expect(net.get("b")).toBe(667n);
    expect(net.get("c")).toBe(667n);
    expect(sum(net)).toBe(2000n);
  });

  it("só os lotes abrangidos pelo cupão recebem desconto", () => {
    const net = allocateNetPrices([t("vip", "VIP", 20000n), t("geral", "GERAL", 5000n)], 3000n, ["VIP"]);
    expect(net.get("vip")).toBe(17000n);
    expect(net.get("geral")).toBe(5000n);
  });

  it("bate com o desconto calculado no checkout para muitos casos", () => {
    const prices = [1n, 333n, 999n, 1250n, 9500n, 12345n];
    for (const a of prices) {
      for (const b of prices) {
        for (const bp of [1n, 1250n, 3333n, 9999n]) {
          const tickets = [t("1", "X", a), t("2", "X", a), t("3", "Y", b)];
          const { discountMinor } = computeDiscount(
            [
              { batchId: "X", lineTotalMinor: a * 2n },
              { batchId: "Y", lineTotalMinor: b },
            ],
            { type: "PERCENTAGE", value: bp, batchIds: [] },
          );
          const net = allocateNetPrices(tickets, discountMinor, null);
          expect(sum(net)).toBe(a * 2n + b - discountMinor);
          for (const [id, v] of net) {
            expect(v, id).toBeGreaterThanOrEqual(0n);
            expect(v).toBeLessThanOrEqual(id === "3" ? b : a);
          }
        }
      }
    }
  });

  it("recusa um desconto maior do que os bilhetes abrangidos", () => {
    expect(() => allocateNetPrices([t("a", "B1", 100n)], 101n, null)).toThrow();
    expect(() => allocateNetPrices([t("a", "B1", 100n)], 10n, ["OUTRO"])).toThrow();
  });
});

describe("settledRefundStatus", () => {
  it("parcial até ao total", () => {
    expect(settledRefundStatus(1000n, 1n)).toBe("PARTIALLY_REFUNDED");
    expect(settledRefundStatus(1000n, 1000n)).toBe("REFUNDED");
    expect(() => settledRefundStatus(1000n, 1001n)).toThrow();
    expect(() => settledRefundStatus(1000n, 0n)).toThrow();
  });
});

describe("buyerMayRequestRefund", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const future = new Date("2026-12-20T20:00:00Z");
  const past = new Date("2026-12-09T20:00:00Z");

  it("permite até ao início do evento", () => {
    expect(buyerMayRequestRefund({ status: "PUBLISHED", startsAt: future }, "PAID", now).allowed).toBe(true);
    expect(buyerMayRequestRefund({ status: "PUBLISHED", startsAt: future }, "PARTIALLY_REFUNDED", now).allowed).toBe(true);
    expect(buyerMayRequestRefund({ status: "PUBLISHED", startsAt: past }, "PAID", now).allowed).toBe(false);
  });

  it("evento cancelado permite sempre; pedido não pago nunca", () => {
    expect(buyerMayRequestRefund({ status: "CANCELLED", startsAt: past }, "PAID", now).allowed).toBe(true);
    expect(buyerMayRequestRefund({ status: "PUBLISHED", startsAt: future }, "PENDING_PAYMENT", now).allowed).toBe(false);
    expect(buyerMayRequestRefund({ status: "PUBLISHED", startsAt: future }, "REFUNDED", now).allowed).toBe(false);
  });
});
