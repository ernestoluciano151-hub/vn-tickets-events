import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listPublishedEvents, publishEvent } from "@/modules/events/application/events";
import { createInvitation } from "@/modules/identity/application/team";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import {
  changePlan,
  getSubscriptionOverview,
  loadEntitlement,
  payOverdueNow,
  processDueSubscriptions,
  setCancelAtPeriodEnd,
  subscribe,
  verifyPendingCharge,
} from "@/modules/subscriptions/application/subscriptions";
import type { SubscriptionBillingGateway, SubscriptionChargeResult } from "@/modules/subscriptions/domain/billing-gateway";
import { PAST_DUE_GRACE_MS, RENEWAL_RETRY_MS, upgradeProrationMinor } from "@/modules/subscriptions/domain/plans";
import { MockSubscriptionBillingGateway } from "@/modules/subscriptions/infrastructure/mock-billing-gateway";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { INVITE_DEPS, addMember, checkoutDeps, checkoutInput, createOrgWithUser, createPublishedEvent, db, resetDb } from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const DAY = 86_400_000;
const mock = () => new MockSubscriptionBillingGateway();
const ask = (plan: string, interval = "MONTHLY", idempotencyKey: string = randomUUID()) => ({ plan, interval, idempotencyKey });

function stubBilling(respond: (n: number) => SubscriptionChargeResult | Error): (() => SubscriptionBillingGateway) & { keys: string[] } {
  const keys: string[] = [];
  const gw: SubscriptionBillingGateway = {
    name: "stub",
    async charge(input) {
      keys.push(input.idempotencyKey);
      const r = respond(keys.length);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return Object.assign(() => gw, { keys });
}

async function endTrial(ctx: AuthContext) {
  await db.organization.update({ where: { id: ctx.organizationId }, data: { trialEndsAt: new Date(Date.now() - 1000) } });
}

/** Subscrição ativa com o período a terminar em `endsInDays` (passado se negativo). */
async function activeSub(ctx: AuthContext, plan: "STARTER" | "BUSINESS" = "STARTER", endsInDays = 20) {
  await endTrial(ctx);
  await subscribe(db, ctx, mock, ask(plan));
  const end = new Date(Date.now() + endsInDays * DAY);
  const start = new Date(end.getTime() - 30 * DAY);
  return db.subscription.update({
    where: { organizationId: ctx.organizationId },
    data: { currentPeriodStart: start, currentPeriodEnd: end },
  });
}

async function draftEvent(ctx: AuthContext) {
  const { event } = await createPublishedEvent(ctx);
  return db.event.update({ where: { id: event.id }, data: { status: "DRAFT", publishedAt: null } });
}

const canSell = async (ctx: AuthContext, now = new Date()) => (await loadEntitlement(db, ctx.organizationId, now)).canSell;

describe("período experimental e vendas", () => {
  it("vende durante o experimental; depois fecha o checkout, a publicação e sai da listagem pública", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    await expect(startCheckout(db, checkoutInput(event.slug, batch.id), checkoutDeps)).resolves.toBeTruthy();
    expect((await listPublishedEvents(db)).map((e) => e.id)).toContain(event.id);

    await endTrial(ctx);
    expect((await listPublishedEvents(db)).map((e) => e.id)).not.toContain(event.id);
    await expect(startCheckout(db, checkoutInput(event.slug, batch.id), checkoutDeps)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("temporariamente fechadas"),
    });
    const draft = await draftEvent(ctx);
    await expect(publishEvent(db, ctx, draft.id)).rejects.toMatchObject({ message: expect.stringContaining("experimental terminou") });
  });

  it("organização suspensa não vende", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    await db.organization.update({ where: { id: ctx.organizationId }, data: { status: "SUSPENDED" } });
    await expect(startCheckout(db, checkoutInput(event.slug, batch.id), checkoutDeps)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a base de dados exige data de fim no experimental", async () => {
    const ctx = await createOrgWithUser();
    await expect(db.organization.update({ where: { id: ctx.organizationId }, data: { trialEndsAt: null } })).rejects.toThrow();
  });
});

describe("subscrever", () => {
  it("durante o experimental: cobra agora, o período começa no fim do experimental e a organização fica ativa", async () => {
    const ctx = await createOrgWithUser();
    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
    const r = await subscribe(db, ctx, mock, ask("BUSINESS", "ANNUAL"));
    expect(r).toEqual({ status: "SUCCEEDED", replay: false });

    const sub = await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } });
    expect(sub).toMatchObject({ plan: "BUSINESS", interval: "ANNUAL", currency: "EUR", priceMinor: 129_000n, status: "ACTIVE" });
    expect(sub.currentPeriodStart.getTime()).toBe(org.trialEndsAt!.getTime());
    const charge = await db.subscriptionCharge.findFirstOrThrow({ where: { organizationId: ctx.organizationId } });
    expect(charge).toMatchObject({ kind: "INITIAL", status: "SUCCEEDED", amountMinor: 129_000n, isSimulated: true });
    expect(charge.providerReference).toBe(`mock_sub_${charge.idempotencyKey}`);
    expect((await db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } })).status).toBe("ACTIVE");

    // Depois do fim do experimental continua a vender (plano pago).
    await endTrial(ctx);
    expect(await canSell(ctx)).toBe(true);
    const audit = await db.auditLog.findMany({ where: { organizationId: ctx.organizationId, action: { startsWith: "subscription." } } });
    expect(audit.map((a) => a.action).sort()).toEqual(["subscription.activated", "subscription.charge_created"]);
  });

  it("depois do experimental terminado volta a abrir as vendas", async () => {
    const ctx = await createOrgWithUser();
    await endTrial(ctx);
    expect(await canSell(ctx)).toBe(false);
    await subscribe(db, ctx, mock, ask("STARTER"));
    expect(await canSell(ctx)).toBe(true);
  });

  it("é idempotente: a mesma chave (também em simultâneo) cobra uma única vez", async () => {
    const ctx = await createOrgWithUser();
    const key = randomUUID();
    const results = await Promise.allSettled([1, 2, 3].map(() => subscribe(db, ctx, mock, ask("STARTER", "MONTHLY", key))));
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await db.subscriptionCharge.count({ where: { organizationId: ctx.organizationId } })).toBe(1);
    await expect(subscribe(db, ctx, mock, ask("STARTER", "MONTHLY", key))).resolves.toEqual({ status: "SUCCEEDED", replay: true });
  });

  it("pedidos simultâneos com chaves diferentes: só um subscreve", async () => {
    const ctx = await createOrgWithUser();
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => subscribe(db, ctx, mock, ask("STARTER"))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.subscriptionCharge.count({ where: { organizationId: ctx.organizationId, status: "SUCCEEDED" } })).toBe(1);
    await expect(subscribe(db, ctx, mock, ask("BUSINESS"))).rejects.toMatchObject({ message: expect.stringContaining("já tem um plano") });
  });

  it("recusa o Starter se a organização já passa os seus limites", async () => {
    const ctx = await createOrgWithUser();
    for (let i = 0; i < 3; i++) await createPublishedEvent(ctx);
    await expect(subscribe(db, ctx, mock, ask("STARTER"))).rejects.toMatchObject({ message: expect.stringContaining("3 eventos publicados") });
    await expect(subscribe(db, ctx, mock, ask("BUSINESS"))).resolves.toMatchObject({ status: "SUCCEEDED" });
  });

  it("cobrança recusada: não muda o plano e mostra o motivo", async () => {
    const ctx = await createOrgWithUser();
    const declined = stubBilling(() => ({ status: "FAILED", providerReference: null, failureReason: "Cartão recusado." }));
    await expect(subscribe(db, ctx, declined, ask("STARTER"))).resolves.toEqual({ status: "FAILED", replay: false });
    expect(await db.subscription.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect(await db.subscriptionCharge.findFirstOrThrow({ where: { organizationId: ctx.organizationId } })).toMatchObject({
      status: "FAILED",
      failureReason: "Cartão recusado.",
    });
  });

  it("sem resposta do provider: fica por confirmar e repete-se com a mesma chave", async () => {
    const ctx = await createOrgWithUser();
    const flaky = stubBilling((n) => (n === 1 ? new Error("timeout") : { status: "SUCCEEDED", providerReference: "ref-123" }));
    await expect(subscribe(db, ctx, flaky, ask("STARTER"))).resolves.toEqual({ status: "PENDING", replay: false });
    // Outra cobrança fica bloqueada enquanto esta não for confirmada.
    await expect(subscribe(db, ctx, flaky, ask("BUSINESS"))).rejects.toMatchObject({ message: expect.stringContaining("por confirmar") });
    await expect(verifyPendingCharge(db, ctx, flaky)).rejects.toMatchObject({ message: expect.stringContaining("2 minutos") });

    const later = new Date(Date.now() + 3 * 60_000);
    expect(await processDueSubscriptions(db, flaky, later)).toMatchObject({ verified: 1 });
    expect(flaky.keys[0]).toBe(flaky.keys[1]);
    expect(await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } })).toMatchObject({ status: "ACTIVE" });
  });
});

describe("limites do plano", () => {
  it("Starter: no máximo 2 eventos publicados em simultâneo; os que já terminaram não contam", async () => {
    const ctx = await createOrgWithUser();
    await activeSub(ctx, "STARTER");
    await createPublishedEvent(ctx);
    const second = await draftEvent(ctx);
    await publishEvent(db, ctx, second.id);
    const third = await draftEvent(ctx);
    await expect(publishEvent(db, ctx, third.id)).rejects.toMatchObject({ message: expect.stringContaining("2 eventos publicados") });

    // Um evento que já terminou deixa de contar.
    await db.event.update({
      where: { id: second.id },
      data: { startsAt: new Date(Date.now() - 2 * DAY), endsAt: new Date(Date.now() - DAY) },
    });
    await expect(publishEvent(db, ctx, third.id)).resolves.toBeUndefined();
  });

  it("Starter: no máximo 3 pessoas na equipa de portaria, contando convites", async () => {
    const ctx = await createOrgWithUser();
    await activeSub(ctx, "STARTER");
    await addMember(ctx, "GATE_CHIEF");
    const invite = (email: string, role = "GATE_OPERATOR") => createInvitation(db, ctx, { email, name: "Operador", role }, INVITE_DEPS);
    await invite("op1@exemplo.test");
    await invite("op2@exemplo.test");
    await expect(invite("op3@exemplo.test")).rejects.toMatchObject({ message: expect.stringContaining("3 pessoas na equipa de portaria") });
    // Reenviar o convite à mesma pessoa substitui o anterior e não conta duas vezes.
    await expect(invite("op2@exemplo.test")).resolves.toBeTruthy();
    // Outros papéis não contam.
    await expect(invite("fin@exemplo.test", "FINANCE_OFFICER")).resolves.toBeTruthy();
  });

  it("experimental: sem limites", async () => {
    const ctx = await createOrgWithUser();
    for (let i = 0; i < 4; i++) await createPublishedEvent(ctx);
    const draft = await draftEvent(ctx);
    await expect(publishEvent(db, ctx, draft.id)).resolves.toBeUndefined();
  });
});

describe("mudar de plano", () => {
  it("subida imediata com rateio do tempo que falta", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "STARTER", 20);
    const now = new Date();
    const expected = upgradeProrationMinor(4_900n, 12_900n, sub.currentPeriodStart, sub.currentPeriodEnd, now);
    const r = await changePlan(db, ctx, mock, ask("BUSINESS"), now);
    expect(r).toMatchObject({ kind: "upgraded", status: "SUCCEEDED", amountMinor: expected });
    expect(expected).toBeGreaterThan(5_000n);
    expect(expected).toBeLessThan(5_400n);
    const after = await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } });
    expect(after).toMatchObject({ plan: "BUSINESS", priceMinor: 12_900n });
    expect(after.currentPeriodEnd.getTime()).toBe(sub.currentPeriodEnd.getTime());
    expect(await db.subscriptionCharge.findFirstOrThrow({ where: { organizationId: ctx.organizationId, kind: "UPGRADE" } })).toMatchObject({
      amountMinor: expected,
      status: "SUCCEEDED",
    });
  });

  it("descida fica marcada para a renovação, que cobra o novo preço e aplica-a", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "BUSINESS", 5);
    await expect(changePlan(db, ctx, mock, ask("STARTER", "ANNUAL"))).resolves.toMatchObject({ kind: "scheduled" });
    expect(await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({
      plan: "BUSINESS",
      scheduledPlan: "STARTER",
      scheduledInterval: "ANNUAL",
    });

    const afterEnd = new Date(sub.currentPeriodEnd.getTime() + 60_000);
    expect(await processDueSubscriptions(db, mock, afterEnd)).toMatchObject({ renewed: 1 });
    const renewed = await db.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(renewed).toMatchObject({ plan: "STARTER", interval: "ANNUAL", priceMinor: 49_000n, scheduledPlan: null, scheduledInterval: null });
    expect(renewed.currentPeriodStart.getTime()).toBe(sub.currentPeriodEnd.getTime());
    // Correr outra vez não cobra de novo.
    expect(await processDueSubscriptions(db, mock, afterEnd)).toMatchObject({ renewed: 0 });
    expect(await db.subscriptionCharge.count({ where: { organizationId: ctx.organizationId, kind: "RENEWAL" } })).toBe(1);
  });

  it("descida recusada se a organização passa os limites do plano mais pequeno; escolher o atual anula a mudança", async () => {
    const ctx = await createOrgWithUser();
    await activeSub(ctx, "BUSINESS");
    for (let i = 0; i < 3; i++) await createPublishedEvent(ctx);
    await expect(changePlan(db, ctx, mock, ask("STARTER"))).rejects.toMatchObject({ message: expect.stringContaining("Starter") });
    await changePlan(db, ctx, mock, ask("BUSINESS", "ANNUAL"));
    expect((await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } })).scheduledInterval).toBe("ANNUAL");
    await expect(changePlan(db, ctx, mock, ask("BUSINESS", "MONTHLY"))).resolves.toEqual({ kind: "unchanged" });
    expect((await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } })).scheduledInterval).toBeNull();
  });
});

describe("cancelar e renovar", () => {
  it("cancelada no fim do período: mantém o plano até lá e depois termina", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "STARTER", 3);
    await setCancelAtPeriodEnd(db, ctx, true);
    expect(await canSell(ctx)).toBe(true);
    await expect(changePlan(db, ctx, mock, ask("BUSINESS"))).rejects.toMatchObject({ message: expect.stringContaining("Retome") });

    // Retomar e voltar a cancelar.
    await setCancelAtPeriodEnd(db, ctx, false);
    await setCancelAtPeriodEnd(db, ctx, true);
    const afterEnd = new Date(sub.currentPeriodEnd.getTime() + 1000);
    expect(await canSell(ctx, afterEnd)).toBe(false);
    expect(await processDueSubscriptions(db, mock, afterEnd)).toMatchObject({ ended: 1, renewed: 0 });
    expect(await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ENDED" });
    expect(await db.subscriptionCharge.count({ where: { organizationId: ctx.organizationId, kind: "RENEWAL" } })).toBe(0);

    // Pode subscrever de novo.
    await expect(subscribe(db, ctx, mock, ask("BUSINESS"))).resolves.toMatchObject({ status: "SUCCEEDED" });
    expect(await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ACTIVE", plan: "BUSINESS", endedAt: null });
  });

  it("subscrever de novo depois de o período cancelado acabar, mesmo antes de o worker passar", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "STARTER", 3);
    await setCancelAtPeriodEnd(db, ctx, true);
    await db.subscription.update({
      where: { id: sub.id },
      data: { currentPeriodStart: new Date(Date.now() - 31 * DAY), currentPeriodEnd: new Date(Date.now() - 60_000) },
    });
    expect(await canSell(ctx)).toBe(false);
    await expect(subscribe(db, ctx, mock, ask("BUSINESS"))).resolves.toMatchObject({ status: "SUCCEEDED" });
    expect(await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ACTIVE", plan: "BUSINESS" });
    expect(await db.auditLog.count({ where: { organizationId: ctx.organizationId, action: "subscription.ended" } })).toBe(1);
  });

  it("renovação recusada: tolerância, nova tentativa só depois de 24 h, e fim sem pagamento", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "STARTER", -0.001);
    const declined = stubBilling(() => ({ status: "FAILED", providerReference: null, failureReason: "Saldo insuficiente." }));
    const t0 = new Date();
    expect(await processDueSubscriptions(db, declined, t0)).toMatchObject({ failed: 1 });
    expect(await db.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "PAST_DUE", renewalFailures: 1 });
    expect(await canSell(ctx, t0)).toBe(true);

    expect(await processDueSubscriptions(db, declined, new Date(t0.getTime() + 60_000))).toMatchObject({ failed: 0 });
    expect(await processDueSubscriptions(db, declined, new Date(t0.getTime() + RENEWAL_RETRY_MS + 60_000))).toMatchObject({ failed: 1 });
    expect(new Set(declined.keys).size).toBe(2);

    const afterGrace = new Date(sub.currentPeriodEnd.getTime() + PAST_DUE_GRACE_MS + 60_000);
    expect(await canSell(ctx, afterGrace)).toBe(false);
    expect(await processDueSubscriptions(db, declined, afterGrace)).toMatchObject({ ended: 1 });
    const ended = await db.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(ended.status).toBe("ENDED");
    const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ctx.organizationId, action: "subscription.ended" } });
    expect(audit.metadata).toMatchObject({ reason: "unpaid" });

    // Avisos por email ao organizador (ADR-0018): um por renovação recusada e um pelo fim.
    const emails = await db.emailMessage.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { createdAt: "asc" } });
    expect(emails.map((e) => e.template)).toEqual(["SUBSCRIPTION_RENEWAL_FAILED", "SUBSCRIPTION_RENEWAL_FAILED", "SUBSCRIPTION_ENDED"]);
    expect(new Set(emails.map((e) => e.toEmail))).toEqual(new Set([ctx.userEmail.toLowerCase()]));
  });

  it("pagar já a renovação em atraso reativa o plano", async () => {
    const ctx = await createOrgWithUser();
    const sub = await activeSub(ctx, "STARTER", -0.001);
    const declined = stubBilling(() => ({ status: "FAILED", providerReference: null, failureReason: "Recusado." }));
    await processDueSubscriptions(db, declined, new Date());
    await expect(payOverdueNow(db, ctx, mock)).resolves.toBe("SUCCEEDED");
    const renewed = await db.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(renewed).toMatchObject({ status: "ACTIVE", renewalFailures: 0 });
    expect(renewed.currentPeriodStart.getTime()).toBe(sub.currentPeriodEnd.getTime());
    await expect(payOverdueNow(db, ctx, mock)).rejects.toMatchObject({ message: expect.stringContaining("Não há nenhuma renovação") });
  });
});

describe("acesso", () => {
  it("o responsável financeiro vê o plano mas não o muda; a portaria não vê", async () => {
    const owner = await createOrgWithUser();
    const finance = await addMember(owner, "FINANCE_OFFICER");
    const gate = await addMember(owner, "GATE_OPERATOR");
    await expect(getSubscriptionOverview(db, finance)).resolves.toMatchObject({ canManage: false, entitlement: { state: "TRIAL" } });
    await expect(subscribe(db, finance, mock, ask("STARTER"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setCancelAtPeriodEnd(db, finance, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getSubscriptionOverview(db, gate)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a chave de idempotência de outra organização não revela nem reaproveita nada", async () => {
    const a = await createOrgWithUser();
    const b = await createOrgWithUser();
    const key = randomUUID();
    await subscribe(db, a, mock, ask("STARTER", "MONTHLY", key));
    await expect(subscribe(db, b, mock, ask("STARTER", "MONTHLY", key))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.subscription.count({ where: { organizationId: b.organizationId } })).toBe(0);
    const overviewB = await getSubscriptionOverview(db, b);
    expect(overviewB.charges).toHaveLength(0);
  });
});
