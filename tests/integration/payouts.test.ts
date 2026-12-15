import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvePayout,
  cancelPayout,
  getPlatformPayouts,
  getWallet,
  rejectPayout,
  requestPayout,
  retryPayout,
  setPayoutAccount,
} from "@/modules/payments/application/payouts";
import { createStaffRefund } from "@/modules/payments/application/refunds";
import type { PayoutGateway, PayoutResult } from "@/modules/payments/domain/payout-gateway";
import { PAYOUT_HOLD_DAYS } from "@/modules/payments/domain/payouts";
import { MockPayoutGateway } from "@/modules/payments/infrastructure/mock-payout-gateway";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import type { PlatformActor } from "@/modules/platform/application/admin";
import { addMember, createOrgWithUser, createPublishedEvent, db, gateway, purchase, resetDb } from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const DAY = 86_400_000;
const PT_IBAN = "PT50 0002 0123 1234 5678 9015 4";
const mockPayouts = () => new MockPayoutGateway();
const refundGateway = () => gateway;

function stubPayouts(respond: (n: number) => PayoutResult): (() => PayoutGateway) & { calls: string[] } {
  const calls: string[] = [];
  const gw: PayoutGateway = {
    name: "stub",
    async send(input) {
      calls.push(input.idempotencyKey);
      return respond(calls.length);
    },
  };
  return Object.assign(() => gw, { calls });
}

async function createPlatformAdmin(opts: { stepUp?: boolean } = {}): Promise<PlatformActor> {
  const user = await db.user.create({
    data: { email: `admin-${randomUUID().slice(0, 8)}@exemplo.test`, name: "Admin", passwordHash: "x", isSuperAdmin: true },
  });
  await db.userMfa.create({ data: { userId: user.id, enabledAt: new Date(), totpSecretEnc: "enc-de-teste" } });
  const session = await db.session.create({
    data: {
      tokenHash: randomUUID(),
      userId: user.id,
      expiresAt: new Date(Date.now() + DAY),
      mfaVerifiedAt: opts.stepUp === false ? null : new Date(),
    },
  });
  return { userId: user.id, sessionId: session.id };
}

/** Evento com vendas já libertadas (terminou há mais do que o período de retenção). */
async function releasedSales(ctx: AuthContext, quantity = 2, priceMinor = 9500n) {
  const { event, batch } = await createPublishedEvent(ctx, { priceMinor });
  const order = await purchase(event.slug, batch.id, quantity);
  await db.event.update({
    where: { id: event.id },
    data: { startsAt: new Date(Date.now() - (PAYOUT_HOLD_DAYS + 2) * DAY), endsAt: new Date(Date.now() - (PAYOUT_HOLD_DAYS + 1) * DAY) },
  });
  return { event, batch, order };
}

/** Conta de destino definida há mais de 24 h (fora do período de bloqueio). */
async function readyAccount(ctx: AuthContext) {
  await setPayoutAccount(db, ctx, { currency: "EUR", holderName: "Org Teste, Lda.", iban: PT_IBAN });
  await db.$executeRaw`UPDATE payout_accounts SET updated_at = now() - interval '25 hours' WHERE organization_id = ${ctx.organizationId}::uuid`;
}

const ask = (amount?: string) => ({ currency: "EUR", amount, idempotencyKey: randomUUID() });
const eur = async (ctx: AuthContext) => (await getWallet(db, ctx)).wallets.find((w) => w.currency === "EUR")!;

describe("carteira — saldo", () => {
  it("retém a receita até o evento terminar há 7 dias e depois liberta-a", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 9500n });
    await purchase(event.slug, batch.id, 2);

    let w = await eur(ctx);
    expect(w).toMatchObject({ ledgerMinor: 19_000n, heldMinor: 19_000n, availableMinor: 0n });
    expect(w.events[0]).toMatchObject({ eventId: event.id, netMinor: 19_000n, released: false });

    await db.event.update({
      where: { id: event.id },
      data: { startsAt: new Date(Date.now() - (PAYOUT_HOLD_DAYS + 2) * DAY), endsAt: new Date(Date.now() - (PAYOUT_HOLD_DAYS + 1) * DAY) },
    });
    w = await eur(ctx);
    expect(w).toMatchObject({ heldMinor: 0n, availableMinor: 19_000n });
    expect(w.events[0].released).toBe(true);
  });

  it("reembolsos confirmados descontam ao evento; evento cancelado fica retido", async () => {
    const ctx = await createOrgWithUser();
    const { event, order } = await releasedSales(ctx, 2);
    await createStaffRefund(db, ctx, refundGateway, {
      orderId: order.orderId,
      ticketIds: [order.tickets[0].id],
      reason: "Cliente não pode ir",
      idempotencyKey: randomUUID(),
    });
    expect(await eur(ctx)).toMatchObject({ ledgerMinor: 9_500n, availableMinor: 9_500n });

    await db.event.update({ where: { id: event.id }, data: { status: "CANCELLED" } });
    expect(await eur(ctx)).toMatchObject({ heldMinor: 9_500n, availableMinor: 0n });
  });

  it("só quem tem finance.read vê a carteira", async () => {
    const ctx = await createOrgWithUser();
    const chief = await addMember(ctx, "GATE_CHIEF");
    await expect(getWallet(db, chief)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    await expect(getWallet(db, finance)).resolves.toBeTruthy();
  });
});

describe("carteira — conta de destino", () => {
  it("guarda só o IBAN mascarado, audita, e só o organizador a pode mudar", async () => {
    const ctx = await createOrgWithUser();
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    await expect(setPayoutAccount(db, finance, { currency: "EUR", holderName: "X", iban: PT_IBAN })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const r = await setPayoutAccount(db, ctx, { currency: "EUR", holderName: "Org Teste, Lda.", iban: PT_IBAN });
    expect(r.ibanMasked).toBe("PT50 •••• 0154");
    const account = await db.payoutAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId } });
    expect(account.ibanMasked).toBe("PT50 •••• 0154");
    expect(JSON.stringify(account)).not.toContain("0002012312345678");
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "payout.account_created" } });
    expect(JSON.stringify(audit.metadata)).not.toContain("0002012312345678");

    await expect(setPayoutAccount(db, ctx, { currency: "EUR", holderName: "Org", iban: "PT50000201231234567890155" })).rejects.toMatchObject({
      code: "VALIDATION",
      details: { iban: expect.any(String) },
    });
  });

  it("bloqueia levantamentos nas 24 h seguintes a uma mudança de conta", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await setPayoutAccount(db, ctx, { currency: "EUR", holderName: "Org Teste, Lda.", iban: PT_IBAN });
    await expect(requestPayout(db, ctx, ask("50"))).rejects.toThrow(/24 horas/);
  });

  it("não deixa mudar a conta com um levantamento em curso", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    await requestPayout(db, ctx, ask("50"));
    await expect(setPayoutAccount(db, ctx, { currency: "EUR", holderName: "Outro", iban: "DE89370400440532013000" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("levantamentos — organização", () => {
  it("pede, reserva o saldo, impede um segundo em aberto e respeita mínimo e máximo", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const finance = await addMember(ctx, "FINANCE_OFFICER");

    await expect(requestPayout(db, finance, ask("5"))).rejects.toMatchObject({ code: "VALIDATION", details: { amount: expect.any(String) } });
    await expect(requestPayout(db, finance, ask("190.01"))).rejects.toMatchObject({ code: "VALIDATION" });

    const { payoutId } = await requestPayout(db, finance, ask("100"));
    const payout = await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } });
    expect(payout).toMatchObject({ status: "REQUESTED", amountMinor: 10_000n, ibanMasked: "PT50 •••• 0154", isSimulated: true });
    expect(await eur(ctx)).toMatchObject({ openPayoutsMinor: 10_000n, availableMinor: 9_000n });

    await expect(requestPayout(db, finance, ask("50"))).rejects.toMatchObject({ code: "CONFLICT" });
    const chief = await addMember(ctx, "GATE_CHIEF");
    await expect(requestPayout(db, chief, ask("50"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("valor vazio pede o saldo disponível todo", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask());
    expect((await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } })).amountMinor).toBe(19_000n);
  });

  it("é idempotente, também com envios concorrentes", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const input = ask("100");
    const results = await Promise.all([requestPayout(db, ctx, input), requestPayout(db, ctx, input), requestPayout(db, ctx, input)]);
    expect(new Set(results.map((r) => r.payoutId)).size).toBe(1);
    expect(await db.payoutRequest.count()).toBe(1);
  });

  it("pedidos concorrentes com chaves diferentes: só um fica em aberto", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const settled = await Promise.allSettled([requestPayout(db, ctx, ask("150")), requestPayout(db, ctx, ask("150"))]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    expect(await db.payoutRequest.count()).toBe(1);
  });

  it("cancela só pedidos por decidir e só da própria organização", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask("100"));

    const other = await createOrgWithUser();
    await expect(cancelPayout(db, other, payoutId)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await cancelPayout(db, ctx, payoutId);
    expect((await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } })).status).toBe("CANCELLED");
    expect(await eur(ctx)).toMatchObject({ availableMinor: 19_000n });
    await expect(cancelPayout(db, ctx, payoutId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a BD recusa um levantamento acima do saldo do ledger, mesmo sem passar pela aplicação", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await expect(
      db.payoutRequest.create({
        data: {
          organizationId: ctx.organizationId,
          amountMinor: 19_001n,
          currency: "EUR",
          destinationLabel: "Org",
          ibanMasked: "PT50 •••• 0154",
          idempotencyKey: randomUUID(),
          requestedByUserId: ctx.userId,
        },
      }),
    ).rejects.toThrow(/levantamento excede o saldo/);
  });
});

describe("levantamentos — plataforma", () => {
  it("aprova: transfere (simulado), marca como pago e lança no ledger", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask("100"));
    const admin = await createPlatformAdmin();

    const overview = await getPlatformPayouts(db, admin);
    expect(overview.queue).toHaveLength(1);
    expect(overview.queue[0].availableMinor).toBe(19_000n);

    expect(await approvePayout(db, admin, mockPayouts, payoutId)).toBe("PAID");
    const payout = await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } });
    expect(payout).toMatchObject({ status: "PAID", decidedByUserId: admin.userId, attempts: 1, providerReference: `mock_po_${payoutId}` });
    expect(payout.paidAt).not.toBeNull();
    const ledger = await db.ledgerEntry.findFirstOrThrow({ where: { type: "PAYOUT" } });
    expect(ledger).toMatchObject({ amountMinor: -10_000n, referenceType: "PayoutRequest", referenceId: payoutId });
    expect(await eur(ctx)).toMatchObject({ ledgerMinor: 9_000n, availableMinor: 9_000n, paidOutMinor: 10_000n, openPayoutsMinor: 0n });
    expect(await db.auditLog.count({ where: { action: { in: ["payout.requested", "platform.payout_approved", "payout.paid"] } } })).toBe(3);

    await expect(approvePayout(db, admin, mockPayouts, payoutId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("exige super-admin com verificação recente", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask("100"));
    const stale = await createPlatformAdmin({ stepUp: false });
    await expect(approvePayout(db, stale, mockPayouts, payoutId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(approvePayout(db, { userId: ctx.userId, sessionId: ctx.sessionId }, mockPayouts, payoutId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } })).status).toBe("REQUESTED");
  });

  it("recusa a aprovação se um reembolso posterior deixou o saldo curto; a recusa liberta o saldo", async () => {
    const ctx = await createOrgWithUser();
    const { order } = await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask());
    await createStaffRefund(db, ctx, refundGateway, {
      orderId: order.orderId,
      ticketIds: [order.tickets[0].id],
      reason: "Reembolso tardio",
      idempotencyKey: randomUUID(),
    });
    const admin = await createPlatformAdmin();
    await expect(approvePayout(db, admin, mockPayouts, payoutId)).rejects.toThrow(/já não cobre/);

    await expect(rejectPayout(db, admin, payoutId, { reason: "x" })).rejects.toMatchObject({ code: "VALIDATION" });
    await rejectPayout(db, admin, payoutId, { reason: "Saldo insuficiente depois de um reembolso." });
    const payout = await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } });
    expect(payout).toMatchObject({ status: "REJECTED", rejectionReason: "Saldo insuficiente depois de um reembolso." });
    expect(await eur(ctx)).toMatchObject({ availableMinor: 9_500n, openPayoutsMinor: 0n });
    expect(await db.ledgerEntry.count({ where: { type: "PAYOUT" } })).toBe(0);
  });

  it("transferência falhada mantém o saldo reservado e pode ser repetida com a mesma chave", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask("100"));
    const admin = await createPlatformAdmin();
    const gw = stubPayouts((n) => (n === 1 ? { providerReference: null, status: "FAILED", failureReason: "Conta inexistente" } : { providerReference: "bank-123", status: "SUCCEEDED" }));

    expect(await approvePayout(db, admin, gw, payoutId)).toBe("FAILED");
    expect(await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } })).toMatchObject({ status: "FAILED", failureReason: "Conta inexistente" });
    expect(await eur(ctx)).toMatchObject({ openPayoutsMinor: 10_000n, availableMinor: 9_000n });

    expect(await retryPayout(db, admin, gw, payoutId)).toBe("PAID");
    expect(gw.calls).toEqual([payoutId, payoutId]);
    expect(await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } })).toMatchObject({ status: "PAID", attempts: 2, providerReference: "bank-123" });
    expect(await db.ledgerEntry.count({ where: { type: "PAYOUT" } })).toBe(1);
  });

  it("pagamento pendente fica em transferência e só pode ser repetido se parado sem referência", async () => {
    const ctx = await createOrgWithUser();
    await releasedSales(ctx);
    await readyAccount(ctx);
    const { payoutId } = await requestPayout(db, ctx, ask("100"));
    const admin = await createPlatformAdmin();
    const gw = stubPayouts(() => ({ providerReference: "bank-pending", status: "PENDING" }));
    expect(await approvePayout(db, admin, gw, payoutId)).toBe("PROCESSING");
    await expect(retryPayout(db, admin, gw, payoutId, new Date(Date.now() + DAY))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.ledgerEntry.count({ where: { type: "PAYOUT" } })).toBe(0);
  });
});
