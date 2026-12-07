import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { cancelPendingOrder, startCheckout } from "@/modules/ticketing/application/checkout";
import {
  createCoupon,
  listCouponsForEvent,
  previewCoupon,
  setCouponActive,
  updateCoupon,
} from "@/modules/ticketing/application/coupons";
import { releaseExpiredReservations } from "@/modules/ticketing/application/reservations";
import type { AppError } from "@/shared/domain/errors";
import {
  addMember,
  checkoutDeps,
  checkoutInput,
  createOrgWithUser,
  createPublishedEvent,
  db,
  gateway,
  resetDb,
  signer,
  WEBHOOK_SECRET,
} from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const withCoupon = (slug: string, batchId: string, qty: number, couponCode: string) => ({
  ...checkoutInput(slug, batchId, qty),
  couponCode,
});

async function pay(orderId: string) {
  const payment = await db.payment.findFirstOrThrow({ where: { orderId } });
  const hook = buildMockWebhook(WEBHOOK_SECRET, {
    type: "payment.succeeded",
    providerReference: payment.providerReference ?? "",
    amountMinor: payment.amountMinor,
    currency: payment.currency,
  });
  return processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);
}

const timesRedeemed = async (id: string) => (await db.discountCoupon.findUniqueOrThrow({ where: { id } })).timesRedeemed;

describe("cupões — gestão", () => {
  it("cria com validação, código único por evento, lotes do próprio evento e auditoria", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const other = await createPublishedEvent(ctx);

    const c = await createCoupon(db, ctx, event.id, { code: "early-20", type: "PERCENTAGE", value: "20", maxRedemptions: "50" });
    expect(c.code).toBe("EARLY-20");
    expect(c.value).toBe(2000n);
    await expect(
      createCoupon(db, ctx, event.id, { code: "EARLY-20", type: "FIXED_AMOUNT", value: "5", maxRedemptions: "1" }),
    ).rejects.toMatchObject({ code: "CONFLICT", details: { code: expect.any(String) } });
    await expect(
      createCoupon(db, ctx, event.id, { code: "CEM", type: "PERCENTAGE", value: "100", maxRedemptions: "1" }),
    ).rejects.toMatchObject({ code: "VALIDATION", details: { value: expect.any(String) } });
    await expect(
      createCoupon(db, ctx, event.id, { code: "PASSADO", type: "PERCENTAGE", value: "5", maxRedemptions: "1", expiresAtLocal: "2020-01-01T10:00" }),
    ).rejects.toMatchObject({ details: { expiresAtLocal: expect.any(String) } });
    await expect(
      createCoupon(db, ctx, event.id, { code: "ALHEIO", type: "PERCENTAGE", value: "5", maxRedemptions: "1", batchIds: [other.batch.id] }),
    ).rejects.toMatchObject({ code: "VALIDATION", details: { batchIds: expect.any(String) } });

    const fixed = await createCoupon(db, ctx, event.id, {
      code: "FIX5",
      type: "FIXED_AMOUNT",
      value: "5,50",
      maxRedemptions: "10",
      batchIds: [batch.id],
    });
    expect(fixed.value).toBe(550n);
    expect(await db.discountCouponBatch.count({ where: { couponId: fixed.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "coupon.created", organizationId: ctx.organizationId } })).toBe(2);
  });

  it("só quem define preços gere cupões; outra organização não vê nem altera", async () => {
    const ctx = await createOrgWithUser();
    const { event } = await createPublishedEvent(ctx);
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    await expect(
      createCoupon(db, finance, event.id, { code: "NOPE", type: "PERCENTAGE", value: "5", maxRedemptions: "1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const c = await createCoupon(db, ctx, event.id, { code: "MEU", type: "PERCENTAGE", value: "5", maxRedemptions: "5" });
    expect(await listCouponsForEvent(db, finance, event.id)).toHaveLength(1);

    const intruder = await createOrgWithUser("ORGANIZER", "Outra");
    await expect(listCouponsForEvent(db, intruder, event.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateCoupon(db, intruder, c.id, { maxRedemptions: "999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setCouponActive(db, intruder, c.id, false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.discountCoupon.findUniqueOrThrow({ where: { id: c.id } })).maxRedemptions).toBe(5);
  });

  it("o limite não desce abaixo das utilizações já contadas", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const c = await createCoupon(db, ctx, event.id, { code: "LIM", type: "PERCENTAGE", value: "10", maxRedemptions: "5" });
    await startCheckout(db, withCoupon(event.slug, batch.id, 1, "LIM"), checkoutDeps);
    await startCheckout(db, withCoupon(event.slug, batch.id, 1, "LIM"), checkoutDeps);
    await expect(updateCoupon(db, ctx, c.id, { maxRedemptions: "1" })).rejects.toMatchObject({ code: "CONFLICT" });
    await updateCoupon(db, ctx, c.id, { maxRedemptions: "2", expiresAtLocal: "2031-01-01T12:00" });
    const after = await db.discountCoupon.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.maxRedemptions).toBe(2);
    expect(after.expiresAt?.toISOString()).toBe("2031-01-01T12:00:00.000Z");
    expect(await db.auditLog.count({ where: { action: "coupon.updated" } })).toBe(1);
  });
});

describe("cupões — checkout", () => {
  it("aplica a percentagem, cobra o total com desconto e mantém a utilização depois de pago", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const c = await createCoupon(db, ctx, event.id, { code: "DEZ", type: "PERCENTAGE", value: "10", maxRedemptions: "5" });

    expect(await previewCoupon(db, event.slug, " dez ")).toMatchObject({ code: "DEZ", type: "PERCENTAGE", value: 1000n });
    const r = await startCheckout(db, withCoupon(event.slug, batch.id, 3, "dez"), checkoutDeps);
    const order = await db.order.findUniqueOrThrow({ where: { id: r.orderId }, include: { payments: true } });
    expect(order.subtotalMinor).toBe(28_500n);
    expect(order.discountMinor).toBe(2_850n);
    expect(order.totalMinor).toBe(25_650n);
    expect(order.couponId).toBe(c.id);
    expect(order.couponCode).toBe("DEZ");
    expect(order.payments[0].amountMinor).toBe(25_650n);
    expect(await timesRedeemed(c.id)).toBe(1);

    await pay(r.orderId);
    expect((await db.order.findUniqueOrThrow({ where: { id: r.orderId } })).status).toBe("PAID");
    expect(await timesRedeemed(c.id)).toBe(1);
    const [row] = await listCouponsForEvent(db, ctx, event.id);
    expect(row).toMatchObject({ paidOrders: 1, pendingOrders: 0, discountGrantedMinor: 2_850n });
  });

  it("com 10 compras em simultâneo e limite 3, só 3 usam o cupão e não ficam lugares presos", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const c = await createCoupon(db, ctx, event.id, { code: "TRES", type: "PERCENTAGE", value: "50", maxRedemptions: "3" });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => startCheckout(db, withCoupon(event.slug, batch.id, 2, "TRES"), checkoutDeps)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected" && (r.reason as AppError).code === "CONFLICT");
    expect(ok).toHaveLength(3);
    expect(refused).toHaveLength(7);
    expect(await timesRedeemed(c.id)).toBe(3);
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved).toBe(6);
    expect(await db.order.count({ where: { couponId: c.id } })).toBe(3);
  });

  it("expirar ou cancelar o pedido devolve a utilização", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const c = await createCoupon(db, ctx, event.id, { code: "VOLTA", type: "PERCENTAGE", value: "10", maxRedemptions: "1" });

    const a = await startCheckout(db, withCoupon(event.slug, batch.id, 1, "VOLTA"), checkoutDeps);
    await expect(startCheckout(db, withCoupon(event.slug, batch.id, 1, "VOLTA"), checkoutDeps)).rejects.toMatchObject({
      details: { couponCode: "Este cupão já atingiu o limite de utilizações." },
    });
    expect(await releaseExpiredReservations(db, { now: new Date(Date.now() + 60 * 60_000) })).toBe(1);
    expect(await timesRedeemed(c.id)).toBe(0);
    expect((await db.order.findUniqueOrThrow({ where: { id: a.orderId } })).status).toBe("EXPIRED");

    const b = await startCheckout(db, withCoupon(event.slug, batch.id, 1, "VOLTA"), checkoutDeps);
    expect(await timesRedeemed(c.id)).toBe(1);
    expect(await cancelPendingOrder(db, b.orderId, "teste")).toBe(true);
    expect(await timesRedeemed(c.id)).toBe(0);
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved).toBe(0);
  });

  it("pagamento tardio volta a contar a utilização; se o limite já foi usado, honra o preço e audita", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const c = await createCoupon(db, ctx, event.id, { code: "TARDE", type: "PERCENTAGE", value: "10", maxRedemptions: "1" });

    const late = await startCheckout(db, withCoupon(event.slug, batch.id, 1, "TARDE"), checkoutDeps);
    await releaseExpiredReservations(db, { now: new Date(Date.now() + 60 * 60_000) });
    // Outro comprador usa a única utilização entretanto libertada.
    await startCheckout(db, withCoupon(event.slug, batch.id, 1, "TARDE"), checkoutDeps);
    expect(await timesRedeemed(c.id)).toBe(1);

    await pay(late.orderId);
    const order = await db.order.findUniqueOrThrow({ where: { id: late.orderId } });
    expect(order.status).toBe("PAID");
    expect(order.totalMinor).toBe(8_550n);
    expect(await timesRedeemed(c.id)).toBe(1);
    expect(await db.auditLog.count({ where: { action: "coupon.limit_exceeded_on_late_payment", entityId: c.id } })).toBe(1);
  });

  it("recusa cupão inexistente, desativado, expirado, de outro evento ou fora dos lotes escolhidos", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const vip = await db.ticketBatch.create({
      data: {
        organizationId: ctx.organizationId,
        eventId: event.id,
        name: "VIP",
        currency: "EUR",
        priceMinor: 25_000n,
        quantityTotal: 10,
        status: "ON_SALE",
      },
    });
    const other = await createPublishedEvent(ctx);
    await createCoupon(db, ctx, other.event.id, { code: "OUTRO", type: "PERCENTAGE", value: "10", maxRedemptions: "5" });
    const off = await createCoupon(db, ctx, event.id, { code: "OFF", type: "PERCENTAGE", value: "10", maxRedemptions: "5" });
    await setCouponActive(db, ctx, off.id, false);
    const old = await createCoupon(db, ctx, event.id, { code: "VELHO", type: "PERCENTAGE", value: "10", maxRedemptions: "5" });
    await db.discountCoupon.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await createCoupon(db, ctx, event.id, { code: "SOVIP", type: "PERCENTAGE", value: "10", maxRedemptions: "5", batchIds: [vip.id] });
    await createCoupon(db, ctx, event.id, { code: "TUDO", type: "FIXED_AMOUNT", value: "200", maxRedemptions: "5" });

    const attempt = (code: string) => startCheckout(db, withCoupon(event.slug, batch.id, 1, code), checkoutDeps);
    await expect(attempt("NAOEXISTE")).rejects.toMatchObject({ details: { couponCode: "Código de cupão inválido." } });
    await expect(attempt("OUTRO")).rejects.toMatchObject({ details: { couponCode: "Código de cupão inválido." } });
    await expect(attempt("OFF")).rejects.toMatchObject({ details: { couponCode: "Código de cupão inválido." } });
    await expect(attempt("VELHO")).rejects.toMatchObject({ details: { couponCode: "Este cupão expirou." } });
    await expect(attempt("SOVIP")).rejects.toMatchObject({
      details: { couponCode: "O cupão não se aplica aos bilhetes selecionados." },
    });
    await expect(attempt("TUDO")).rejects.toMatchObject({ code: "VALIDATION", details: { couponCode: expect.any(String) } });
    // Nenhuma tentativa falhada deixa lugares ou utilizações presos.
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved).toBe(0);
    expect(await db.discountCoupon.aggregate({ _sum: { timesRedeemed: true } })).toMatchObject({ _sum: { timesRedeemed: 0 } });
  });

  it("a BD recusa desconto sem cupão e códigos fora do formato", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const r = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    await expect(
      db.$executeRaw`UPDATE orders SET discount_minor = 100, total_minor = subtotal_minor - 100 WHERE id = ${r.orderId}::uuid`,
    ).rejects.toThrow(/orders_coupon_consistent/);
    await expect(
      db.discountCoupon.create({
        data: { organizationId: ctx.organizationId, eventId: event.id, code: "minusc", type: "PERCENTAGE", value: 10n, maxRedemptions: 1 },
      }),
    ).rejects.toThrow(/discount_coupons_code_format/);
  });
});
