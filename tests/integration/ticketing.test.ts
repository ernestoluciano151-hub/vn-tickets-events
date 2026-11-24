import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createBatch, createEvent, publishEvent, setBatchStatus } from "@/modules/events/application/events";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { releaseExpiredReservations } from "@/modules/ticketing/application/reservations";
import { AppError } from "@/shared/domain/errors";
import {
  checkoutDeps,
  checkoutInput,
  createOrgWithUser,
  createPublishedEvent,
  db,
  gateway,
  purchase,
  resetDb,
  signer,
  WEBHOOK_SECRET,
} from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

describe("eventos e lotes", () => {
  it("cria evento, lote e publica; respeita capacidade", async () => {
    const ctx = await createOrgWithUser();
    const event = await createEvent(db, ctx, {
      title: "Summit Teste",
      venueName: "CCB",
      city: "Lisboa",
      country: "PT",
      timezone: "Europe/Lisbon",
      startsAtLocal: "2030-05-10T09:00",
      endsAtLocal: "2030-05-10T18:00",
      capacity: "100",
      currency: "EUR",
    });
    expect(event.status).toBe("DRAFT");
    expect(event.startsAt.toISOString()).toBe("2030-05-10T08:00:00.000Z");

    const batch = await createBatch(db, ctx, event.id, { name: "Geral", price: "95,00", quantityTotal: "80" });
    expect(batch.priceMinor).toBe(9500n);
    await expect(createBatch(db, ctx, event.id, { name: "VIP", price: "250", quantityTotal: "30" })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(publishEvent(db, ctx, event.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await setBatchStatus(db, ctx, batch.id, "ON_SALE");
    await publishEvent(db, ctx, event.id);
    expect((await db.event.findUniqueOrThrow({ where: { id: event.id } })).status).toBe("PUBLISHED");
  });

  it("criação concorrente de lotes não excede a capacidade do evento", async () => {
    const ctx = await createOrgWithUser();
    const event = await createEvent(db, ctx, {
      title: "Capacidade",
      venueName: "Local",
      city: "Luanda",
      country: "AO",
      timezone: "Africa/Luanda",
      startsAtLocal: "2030-05-10T09:00",
      endsAtLocal: "2030-05-10T18:00",
      capacity: "100",
      currency: "AOA",
    });
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) => createBatch(db, ctx, event.id, { name: `L${i}`, price: "1000", quantityTotal: "40" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const sum = await db.ticketBatch.aggregate({ where: { eventId: event.id }, _sum: { quantityTotal: true } });
    expect(sum._sum.quantityTotal).toBe(80);
  });
});

describe("checkout e pagamentos", () => {
  it("compra completa: reserva → webhook → PAID, bilhetes emitidos, ledger", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const result = await purchase(event.slug, batch.id, 3);

    const order = await db.order.findUniqueOrThrow({ where: { id: result.orderId }, include: { items: true } });
    expect(order.status).toBe("PAID");
    expect(order.totalMinor).toBe(28500n);
    expect(order.items[0].unitPriceMinor).toBe(9500n);
    expect(result.tickets).toHaveLength(3);
    const b = await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(b.quantitySold).toBe(3);
    expect(b.quantityReserved).toBe(0);
    const ledger = await db.ledgerEntry.findMany({ where: { organizationId: ctx.organizationId } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0].amountMinor).toBe(28500n);
    expect(await db.outboxEvent.count({ where: { topic: "order.paid" } })).toBe(1);
  });

  it("snapshot de preço: alterar o lote depois não altera o pedido", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const result = await purchase(event.slug, batch.id, 1);
    await db.ticketBatch.update({ where: { id: batch.id }, data: { priceMinor: 99999n, name: "Renomeado" } });
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: result.orderId } });
    expect(item.unitPriceMinor).toBe(9500n);
    expect(item.batchNameSnapshot).toBe("Geral");
  });

  it("não há overselling com 40 checkouts concorrentes para 10 bilhetes", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { quantity: 10 });
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const soldOut = results.filter((r) => r.status === "rejected" && (r.reason as AppError).code === "SOLD_OUT");
    expect(ok).toHaveLength(10);
    expect(soldOut).toHaveLength(30);
    const b = await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(b.quantityReserved).toBe(10);
  });

  it("checkout é idempotente pela chave do formulário", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const input = checkoutInput(event.slug, batch.id, 2);
    const a = await startCheckout(db, input, checkoutDeps);
    const b = await startCheckout(db, input, checkoutDeps);
    expect(b.orderId).toBe(a.orderId);
    expect(b.accessToken).toBe(a.accessToken);
    expect(await db.order.count()).toBe(1);
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved).toBe(2);
  });

  it("webhook repetido (mesmo event ID) não duplica bilhetes nem ledger", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const r = await startCheckout(db, checkoutInput(event.slug, batch.id, 2), checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: r.orderId } });
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer).catch((e) => e)),
    );
    expect(results.some((x) => x?.status === "processed")).toBe(true);
    expect(await db.ticket.count({ where: { orderId: r.orderId } })).toBe(2);
    expect(await db.ledgerEntry.count()).toBe(1);

    // Evento distinto (novo ID) para o mesmo pagamento também é idempotente.
    const again = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    const second = await processPaymentWebhook(db, gateway, again.rawBody, again.headers, signer);
    expect(second).toEqual({ status: "processed", outcome: "ALREADY_PROCESSED" });
    expect(await db.ticket.count({ where: { orderId: r.orderId } })).toBe(2);
  });

  it("webhook com assinatura inválida é rejeitado e não altera estado", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const r = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: r.orderId } });
    const forged = buildMockWebhook("f".repeat(40), {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    await expect(processPaymentWebhook(db, gateway, forged.rawBody, forged.headers, signer)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect((await db.order.findUniqueOrThrow({ where: { id: r.orderId } })).status).toBe("PENDING_PAYMENT");
  });

  it("montante divergente vai para revisão sem emitir bilhetes", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const r = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: r.orderId } });
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: 1n,
      currency: "EUR",
    });
    const res = await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);
    expect(res).toEqual({ status: "processed", outcome: "PAYMENT_REVIEW" });
    expect(await db.ticket.count()).toBe(0);
  });

  it("reserva expirada liberta stock; pagamento tardio recupera stock se disponível", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { quantity: 1 });
    const r = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    const released = await releaseExpiredReservations(db, { now: new Date(Date.now() + 60 * 60_000) });
    expect(released).toBe(1);
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved).toBe(0);

    const payment = await db.payment.findFirstOrThrow({ where: { orderId: r.orderId } });
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    const res = await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);
    expect(res).toEqual({ status: "processed", outcome: "PAID" });
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantitySold).toBe(1);
  });

  it("pagamento tardio sem stock disponível fica em PAYMENT_REVIEW", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { quantity: 1 });
    const late = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    await releaseExpiredReservations(db, { now: new Date(Date.now() + 60 * 60_000) });
    await purchase(event.slug, batch.id, 1); // outro comprador fica com o último bilhete
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: late.orderId } });
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    const res = await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);
    expect(res).toEqual({ status: "processed", outcome: "PAYMENT_REVIEW" });
    const b = await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(b.quantitySold).toBe(1);
  });

  it("ledger é append-only (UPDATE/DELETE bloqueados pela BD)", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    await purchase(event.slug, batch.id, 1);
    const entry = await db.ledgerEntry.findFirstOrThrow();
    await expect(db.ledgerEntry.update({ where: { id: entry.id }, data: { amountMinor: 1n } })).rejects.toThrow(/append-only/);
    await expect(db.ledgerEntry.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });

  it("constraint da BD impede overselling mesmo com SQL direto", async () => {
    const ctx = await createOrgWithUser();
    const { batch } = await createPublishedEvent(ctx, { quantity: 5 });
    await expect(
      db.ticketBatch.update({ where: { id: batch.id }, data: { quantitySold: 6 } }),
    ).rejects.toThrow();
    void randomUUID;
  });
});
