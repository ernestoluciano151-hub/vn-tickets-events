import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import {
  approveRefundRequest,
  createStaffRefund,
  getOrderRefundState,
  rejectRefundRequest,
  requestBuyerRefund,
  retryRefund,
} from "@/modules/payments/application/refunds";
import type { PaymentGateway, RefundResult } from "@/modules/payments/domain/gateway";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { createCoupon } from "@/modules/ticketing/application/coupons";
import {
  addMember,
  checkoutDeps,
  checkoutInput,
  createOrgWithUser,
  createPublishedEvent,
  db,
  gateway,
  purchase,
  qrKeys,
  resetDb,
  signer,
  tokenFor,
  WEBHOOK_SECRET,
} from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const mock = () => gateway;

/** Gateway de teste com resposta de reembolso controlada (o resto delega no simulador). */
function stubGateway(respond: (n: number) => RefundResult | Promise<RefundResult>): PaymentGateway & { calls: string[] } {
  const calls: string[] = [];
  return {
    provider: "MOCK",
    calls,
    createCheckout: (i) => gateway.createCheckout(i),
    verifyWebhook: (b, h, n) => gateway.verifyWebhook(b, h, n),
    async refund(input) {
      calls.push(input.idempotencyKey);
      return respond(calls.length);
    },
  };
}

const staff = (orderId: string, ticketIds: string[], extra: Record<string, unknown> = {}) => ({
  orderId,
  ticketIds,
  reason: "Pedido do cliente por telefone",
  idempotencyKey: randomUUID(),
  ...extra,
});

const ledgerRefunds = (orgId: string) => db.ledgerEntry.findMany({ where: { organizationId: orgId, type: "REFUND" } });
const sold = async (batchId: string) => (await db.ticketBatch.findUniqueOrThrow({ where: { id: batchId } })).quantitySold;

describe("reembolsos — equipa", () => {
  it("reembolso parcial: anula o bilhete, devolve o lugar, estorna no ledger e marca parcial", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 9500n });
    const order = await purchase(event.slug, batch.id, 3);
    expect(await sold(batch.id)).toBe(3);

    const r = await createStaffRefund(db, ctx, mock, staff(order.orderId, [order.tickets[0].id]));
    expect(r.status).toBe("SUCCEEDED");

    const ticket = await db.ticket.findUniqueOrThrow({ where: { id: order.tickets[0].id } });
    expect(ticket.status).toBe("REFUNDED");
    expect(await sold(batch.id)).toBe(2);
    const ledger = await ledgerRefunds(ctx.organizationId);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].amountMinor).toBe(-9500n);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.orderId } })).status).toBe("PARTIALLY_REFUNDED");
    expect((await db.payment.findUniqueOrThrow({ where: { id: order.payment.id } })).status).toBe("PARTIALLY_REFUNDED");
    const refund = await db.refund.findUniqueOrThrow({ where: { id: r.refundId }, include: { tickets: true } });
    expect(refund).toMatchObject({ source: "STAFF", attempts: 1, providerReference: `mock_rf_${r.refundId}` });
    expect(refund.tickets).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: { in: ["refund.created", "refund.succeeded"] } } })).toBe(2);
    expect(await db.outboxEvent.count({ where: { topic: { in: ["refund.approved", "refund.succeeded"] } } })).toBe(2);

    // O bilhete reembolsado é recusado na portaria.
    const scan = await validateTicket(db, ctx, { input: tokenFor(ticket), eventId: event.id }, qrKeys);
    expect(scan.result).toBe("REFUNDED");
  });

  it("dois reembolsos parciais com cupão somam exatamente o total pago e fecham como REFUNDED", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 1000n });
    await createCoupon(db, ctx, event.id, { code: "TERCO", type: "FIXED_AMOUNT", value: "10", maxRedemptions: "5" });
    const checkout = await startCheckout(db, { ...checkoutInput(event.slug, batch.id, 3), couponCode: "TERCO" }, checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: checkout.orderId } });
    expect(payment.amountMinor).toBe(2000n);
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);

    const state = await getOrderRefundState(db, ctx, checkout.orderId);
    expect(state.tickets.map((t) => t.netMinor).reduce((a, b) => a + b, 0n)).toBe(2000n);
    const [first, ...rest] = state.tickets;

    await createStaffRefund(db, ctx, mock, staff(checkout.orderId, [first.id]));
    await createStaffRefund(db, ctx, mock, staff(checkout.orderId, rest.map((t) => t.id)));

    const total = (await ledgerRefunds(ctx.organizationId)).reduce((a, e) => a + e.amountMinor, 0n);
    expect(total).toBe(-2000n);
    expect((await db.order.findUniqueOrThrow({ where: { id: checkout.orderId } })).status).toBe("REFUNDED");
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("REFUNDED");
    await expect(createStaffRefund(db, ctx, mock, staff(checkout.orderId, [first.id]))).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("valor personalizado só até ao valor dos bilhetes; bilhete que já entrou é recusado", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 5000n });
    const order = await purchase(event.slug, batch.id, 2);
    const [a, b] = order.tickets;

    await expect(createStaffRefund(db, ctx, mock, staff(order.orderId, [a.id], { amount: "50,01" }))).rejects.toMatchObject({
      code: "VALIDATION",
      details: { amount: expect.any(String) },
    });
    const partial = await createStaffRefund(db, ctx, mock, staff(order.orderId, [a.id], { amount: "40" }));
    expect((await db.refund.findUniqueOrThrow({ where: { id: partial.refundId } })).amountMinor).toBe(4000n);

    await validateTicket(db, ctx, { input: tokenFor(b), eventId: event.id }, qrKeys);
    await expect(createStaffRefund(db, ctx, mock, staff(order.orderId, [b.id]))).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("já deu entrada"),
    });
  });

  it("idempotente pela chave do formulário: um duplo envio cria um só reembolso", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const input = staff(order.orderId, [order.tickets[0].id]);
    const [x, y] = await Promise.all([createStaffRefund(db, ctx, mock, input), createStaffRefund(db, ctx, mock, input)]);
    expect(x.refundId).toBe(y.refundId);
    expect(await db.refund.count()).toBe(1);
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(1);
  });

  it("concorrência: 10 reembolsos simultâneos do mesmo bilhete → 1 aceite", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => createStaffRefund(db, ctx, mock, staff(order.orderId, [order.tickets[0].id]))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.refund.count()).toBe(1);
    expect(await sold(batch.id)).toBe(0);
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(1);
  });

  it("a base de dados recusa reembolsos acima do valor pago (trigger)", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 1000n });
    const order = await purchase(event.slug, batch.id, 1);
    await expect(
      db.refund.create({
        data: {
          organizationId: ctx.organizationId,
          eventId: event.id,
          orderId: order.orderId,
          paymentId: order.payment.id,
          amountMinor: 1001n,
          currency: "EUR",
          reason: "Teste do trigger",
          source: "STAFF",
          status: "PROCESSING",
          requestedByUserId: ctx.userId,
          decidedAt: new Date(),
          idempotencyKey: randomUUID(),
        },
      }),
    ).rejects.toThrow(/excedem o montante pago/);
  });

  it("isolamento e permissões: outra organização não vê o pedido; chefe de portaria não reembolsa", async () => {
    const ctxA = await createOrgWithUser();
    const ctxB = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctxA);
    const order = await purchase(event.slug, batch.id, 1);

    await expect(getOrderRefundState(db, ctxB, order.orderId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createStaffRefund(db, ctxB, mock, staff(order.orderId, [order.tickets[0].id]))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const chief = await addMember(ctxA, "GATE_CHIEF");
    await expect(createStaffRefund(db, chief, mock, staff(order.orderId, [order.tickets[0].id]))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const finance = await addMember(ctxA, "FINANCE_OFFICER");
    expect((await createStaffRefund(db, finance, mock, staff(order.orderId, [order.tickets[0].id]))).status).toBe("SUCCEEDED");
  });

  it("pagamento confirmado sem stock (PAYMENT_REVIEW): reembolsa o pagamento inteiro", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { quantity: 1, priceMinor: 3000n });
    const checkout = await startCheckout(db, checkoutInput(event.slug, batch.id, 1), checkoutDeps);
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: checkout.orderId } });
    // Reserva expira e outro comprador fica com o último lugar.
    await db.order.update({ where: { id: checkout.orderId }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    const { releaseExpiredReservations } = await import("@/modules/ticketing/application/reservations");
    await releaseExpiredReservations(db);
    await purchase(event.slug, batch.id, 1);
    const late = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    await processPaymentWebhook(db, gateway, late.rawBody, late.headers, signer);
    expect((await db.order.findUniqueOrThrow({ where: { id: checkout.orderId } })).status).toBe("PAYMENT_REVIEW");

    const state = await getOrderRefundState(db, ctx, checkout.orderId);
    expect(state.wholePaymentOnly).toBe(true);
    const r = await createStaffRefund(db, ctx, mock, staff(checkout.orderId, []));
    expect(r.status).toBe("SUCCEEDED");
    expect((await db.order.findUniqueOrThrow({ where: { id: checkout.orderId } })).status).toBe("REFUNDED");
    expect(await sold(batch.id)).toBe(1); // o lugar do outro comprador mantém-se

    // Um reenvio do webhook de pagamento depois do reembolso não volta a emitir nem a lançar a venda.
    const again = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: payment.providerReference ?? "",
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
    const res = await processPaymentWebhook(db, gateway, again.rawBody, again.headers, signer);
    expect(res).toEqual({ status: "processed", outcome: "ALREADY_PROCESSED" });
    expect(await db.ticket.count({ where: { orderId: checkout.orderId } })).toBe(0);
  });
});

describe("reembolsos — provider", () => {
  it("falha do provider: bilhete continua anulado, sem estorno no ledger; repetir conclui", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const flaky = stubGateway((n) =>
      n === 1 ? { providerReference: "rf_1", status: "FAILED", failureReason: "Saldo insuficiente na conta do comerciante" } : { providerReference: "rf_1", status: "SUCCEEDED" },
    );

    const r = await createStaffRefund(db, ctx, () => flaky, staff(order.orderId, [order.tickets[0].id]));
    expect(r.status).toBe("FAILED");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: order.tickets[0].id } })).status).toBe("REFUNDED");
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(0);
    expect((await db.refund.findUniqueOrThrow({ where: { id: r.refundId } })).failureReason).toContain("Saldo insuficiente");

    expect((await retryRefund(db, ctx, () => flaky, r.refundId)).status).toBe("SUCCEEDED");
    expect(flaky.calls).toEqual([r.refundId, r.refundId]); // mesma chave de idempotência
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(1);
    await expect(retryRefund(db, ctx, () => flaky, r.refundId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("exceção de rede conta como falha e pode ser repetida", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const down = stubGateway(() => {
      throw new Error("ECONNRESET");
    });
    const r = await createStaffRefund(db, ctx, () => down, staff(order.orderId, [order.tickets[0].id]));
    expect(r.status).toBe("FAILED");
    expect((await db.refund.findUniqueOrThrow({ where: { id: r.refundId } })).failureReason).toBe(
      "Sem resposta do processador de pagamentos.",
    );
  });

  it("provider assíncrono: PENDING até ao webhook refund.succeeded (reenvio do webhook é duplicado)", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 9500n });
    const order = await purchase(event.slug, batch.id, 2);
    const asyncGw = stubGateway(() => ({ providerReference: "rf_async_1", status: "PENDING" }));

    const r = await createStaffRefund(db, ctx, () => asyncGw, staff(order.orderId, [order.tickets[1].id]));
    expect(r.status).toBe("PROCESSING");
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(0);
    // Ainda à espera do provider: não pode ser repetido.
    await expect(retryRefund(db, ctx, () => asyncGw, r.refundId)).rejects.toMatchObject({ code: "CONFLICT" });

    const wrong = buildMockWebhook(WEBHOOK_SECRET, { type: "refund.succeeded", providerReference: "rf_async_1", amountMinor: 1n, currency: "EUR" });
    expect(await processPaymentWebhook(db, gateway, wrong.rawBody, wrong.headers, signer)).toEqual({
      status: "processed",
      outcome: "REFUND_REVIEW",
    });

    const hook = buildMockWebhook(WEBHOOK_SECRET, { type: "refund.succeeded", providerReference: "rf_async_1", amountMinor: 9500n, currency: "EUR" });
    expect(await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer)).toEqual({
      status: "processed",
      outcome: "REFUND_SUCCEEDED",
    });
    expect(await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer)).toEqual({ status: "duplicate" });
    const late = buildMockWebhook(WEBHOOK_SECRET, { type: "refund.failed", providerReference: "rf_async_1", amountMinor: 9500n, currency: "EUR" });
    expect(await processPaymentWebhook(db, gateway, late.rawBody, late.headers, signer)).toEqual({
      status: "processed",
      outcome: "ALREADY_PROCESSED",
    });
    expect((await db.refund.findUniqueOrThrow({ where: { id: r.refundId } })).status).toBe("SUCCEEDED");
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(1);
  });
});

describe("reembolsos — pedido do comprador", () => {
  const buyer = (ticketIds: string[], extra: Record<string, unknown> = {}) => ({
    ticketIds,
    reason: "Não vou poder estar presente",
    idempotencyKey: randomUUID(),
    ...extra,
  });

  it("pedido fica por decidir com os bilhetes válidos; só um aberto por pedido; aprovar conclui", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 9500n });
    const order = await purchase(event.slug, batch.id, 2);

    const { refundId } = await requestBuyerRefund(db, order.orderId, buyer([order.tickets[0].id]));
    const req = await db.refund.findUniqueOrThrow({ where: { id: refundId } });
    expect(req).toMatchObject({ status: "REQUESTED", source: "BUYER", requestedByUserId: null, amountMinor: 9500n });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: order.tickets[0].id } })).status).toBe("VALID");

    await expect(requestBuyerRefund(db, order.orderId, buyer([order.tickets[1].id]))).rejects.toMatchObject({ code: "CONFLICT" });
    // A equipa não cria outro reembolso por cima de um pedido por decidir.
    await expect(createStaffRefund(db, ctx, mock, staff(order.orderId, [order.tickets[1].id]))).rejects.toMatchObject({
      code: "CONFLICT",
    });

    expect((await approveRefundRequest(db, ctx, mock, refundId)).status).toBe("SUCCEEDED");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: order.tickets[0].id } })).status).toBe("REFUNDED");
    await expect(approveRefundRequest(db, ctx, mock, refundId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await ledgerRefunds(ctx.organizationId)).toHaveLength(1);
  });

  it("recusar exige motivo; depois o comprador pode voltar a pedir", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const { refundId } = await requestBuyerRefund(db, order.orderId, buyer([order.tickets[0].id]));

    await expect(rejectRefundRequest(db, ctx, refundId, { reason: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    await rejectRefundRequest(db, ctx, refundId, { reason: "Fora da política de reembolsos do evento" });
    expect(await db.refund.findUniqueOrThrow({ where: { id: refundId } })).toMatchObject({
      status: "REJECTED",
      rejectionReason: "Fora da política de reembolsos do evento",
      decidedByUserId: ctx.userId,
    });
    await expect(rejectRefundRequest(db, ctx, refundId, { reason: "Outra vez" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(requestBuyerRefund(db, order.orderId, buyer([order.tickets[0].id]))).resolves.toBeTruthy();
  });

  it("aprovação falha se o bilhete entrou entretanto; política: não depois do início do evento", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const { refundId } = await requestBuyerRefund(db, order.orderId, buyer([order.tickets[0].id]));
    await validateTicket(db, ctx, { input: tokenFor(order.tickets[0]), eventId: event.id }, qrKeys);
    await expect(approveRefundRequest(db, ctx, mock, refundId)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("Recuse o pedido"),
    });
    expect((await db.refund.findUniqueOrThrow({ where: { id: refundId } })).status).toBe("REQUESTED");

    const later = new Date(event.startsAt.getTime() + 60_000);
    const other = await purchase(event.slug, batch.id, 1);
    await expect(requestBuyerRefund(db, other.orderId, buyer([other.tickets[0].id]), later)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("já começou"),
    });
  });

  it("outra organização não decide pedidos alheios", async () => {
    const ctxA = await createOrgWithUser();
    const ctxB = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctxA);
    const order = await purchase(event.slug, batch.id, 1);
    const { refundId } = await requestBuyerRefund(db, order.orderId, buyer([order.tickets[0].id]));
    await expect(approveRefundRequest(db, ctxB, mock, refundId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(rejectRefundRequest(db, ctxB, refundId, { reason: "Não é meu" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
