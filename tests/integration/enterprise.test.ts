import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { publishEvent } from "@/modules/events/application/events";
import { createInvitation } from "@/modules/identity/application/team";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import { queueEnterpriseContractNotices, renderEmail } from "@/modules/notifications/application/emails";
import type { PlatformActor } from "@/modules/platform/application/admin";
import {
  assignEnterprise,
  contractEnd,
  endEnterprise,
  listEnterpriseContractsEnding,
  updateEnterprise,
} from "@/modules/platform/application/enterprise";
import {
  changePlan,
  getSubscriptionOverview,
  loadEntitlement,
  payOverdueNow,
  processDueSubscriptions,
  setCancelAtPeriodEnd,
  subscribe,
} from "@/modules/subscriptions/application/subscriptions";
import type { SubscriptionBillingGateway } from "@/modules/subscriptions/domain/billing-gateway";
import { MockSubscriptionBillingGateway } from "@/modules/subscriptions/infrastructure/mock-billing-gateway";
import { utcToZonedLocal } from "@/shared/domain/time";
import { INVITE_DEPS, ORDER_SECRET, addMember, createOrgWithUser, createPublishedEvent, db, resetDb } from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const DAY = 86_400_000;
const TZ = "Europe/Lisbon"; // organizações de teste são de Portugal
const mock = () => new MockSubscriptionBillingGateway();
const ask = (plan: string) => ({ plan, interval: "MONTHLY", idempotencyKey: randomUUID() });
const localDay = (offsetDays: number) => utcToZonedLocal(new Date(Date.now() + offsetDays * DAY), TZ).slice(0, 10);

/** Gateway que regista cada pedido: o Enterprise nunca deve chegar aqui. */
function recordingBilling(): (() => SubscriptionBillingGateway) & { calls: number } {
  const resolver = Object.assign(() => gw, { calls: 0 });
  const gw: SubscriptionBillingGateway = {
    name: "stub",
    async charge(input) {
      resolver.calls++;
      return { status: "SUCCEEDED", providerReference: `ref_${input.chargeId}` };
    },
  };
  return resolver;
}

async function superAdmin(opts: { stepUp?: boolean } = {}): Promise<PlatformActor> {
  const user = await db.user.create({
    data: {
      email: `admin-${randomUUID().slice(0, 8)}@exemplo.test`,
      name: "Admin",
      passwordHash: "x",
      isSuperAdmin: true,
      mfa: { create: { enabledAt: new Date(), totpSecretEnc: "não-usado-neste-teste" } },
    },
  });
  const session = await db.session.create({
    data: { tokenHash: randomUUID(), userId: user.id, expiresAt: new Date(Date.now() + 3600_000), mfaVerifiedAt: opts.stepUp === false ? null : new Date() },
  });
  return { userId: user.id, sessionId: session.id };
}

const terms = (organizationId: string, over: Record<string, string> = {}) => ({
  organizationId,
  contractReference: "CT-2027/014",
  validUntil: localDay(365),
  interval: "ANNUAL",
  price: "15 000,00",
  maxActiveEvents: "",
  maxGateTeam: "",
  reason: "Contrato assinado com o cliente",
  ...over,
});

async function draftEvent(ctx: AuthContext) {
  const { event } = await createPublishedEvent(ctx);
  return db.event.update({ where: { id: event.id }, data: { status: "DRAFT", publishedAt: null } });
}

async function expireContract(ctx: AuthContext, daysAgo: number) {
  const end = new Date(Date.now() - daysAgo * DAY);
  await db.subscription.update({
    where: { organizationId: ctx.organizationId },
    data: { currentPeriodStart: new Date(end.getTime() - 90 * DAY), currentPeriodEnd: end },
  });
}

describe("Enterprise atribuído pela plataforma", () => {
  it("atribui: o experimental passa a ativa, aplica os limites do contrato e fica auditado", async () => {
    const ctx = await createOrgWithUser();
    const admin = await superAdmin();
    await createPublishedEvent(ctx);
    const validUntil = localDay(200);

    const result = await assignEnterprise(db, admin, terms(ctx.organizationId, { validUntil, maxActiveEvents: "1", maxGateTeam: "1" }));
    expect(result).toMatchObject({ replacedPlan: null });
    expect(result.endsAt.getTime()).toBe(contractEnd(validUntil, TZ).getTime());

    const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, include: { subscription: true } });
    expect(org.status).toBe("ACTIVE");
    expect(org.subscription).toMatchObject({
      plan: "ENTERPRISE",
      interval: "ANNUAL",
      priceMinor: 1_500_000n,
      currency: "EUR",
      status: "ACTIVE",
      contractReference: "CT-2027/014",
      maxActiveEvents: 1,
      maxGateTeam: 1,
      isSimulated: false,
    });
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({
      state: "ACTIVE",
      plan: "ENTERPRISE",
      canSell: true,
      limits: { maxActiveEvents: 1, maxGateTeam: 1 },
    });
    // Nunca há cobranças do Enterprise.
    expect(await db.subscriptionCharge.count({ where: { organizationId: ctx.organizationId } })).toBe(0);

    // Limites do contrato, com mensagem própria.
    const draft = await draftEvent(ctx);
    await expect(publishEvent(db, ctx, draft.id)).rejects.toMatchObject({ message: expect.stringContaining("contrato Enterprise permite 1 eventos") });
    const invite = (email: string) => createInvitation(db, ctx, { email, name: "Operador", role: "GATE_OPERATOR" }, INVITE_DEPS);
    await invite("op1@exemplo.test");
    await expect(invite("op2@exemplo.test")).rejects.toMatchObject({ message: expect.stringContaining("contrato Enterprise permite 1 pessoas") });

    const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ctx.organizationId, action: "platform.enterprise_assigned" } });
    expect(audit.actorUserId).toBe(admin.userId);
    expect(audit.metadata).toMatchObject({
      reason: "Contrato assinado com o cliente",
      contractReference: "CT-2027/014",
      priceMinor: "1500000",
      maxActiveEvents: 1,
      previousOrganizationStatus: "TRIAL",
      replaced: null,
    });
    expect(await db.outboxEvent.count({ where: { organizationId: ctx.organizationId, topic: "subscription.activated" } })).toBe(1);

    // Segundo contrato em cima do primeiro: recusado (altera-se em vez disso).
    await expect(assignEnterprise(db, admin, terms(ctx.organizationId))).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Altere o contrato") });
  });

  it("só a plataforma, com 2FA confirmada nesta sessão; valida o contrato", async () => {
    const ctx = await createOrgWithUser();
    const admin = await superAdmin();
    const stale = await superAdmin({ stepUp: false });
    const regular = await db.user.create({ data: { email: `u-${randomUUID().slice(0, 8)}@exemplo.test`, name: "U", passwordHash: "x" } });
    const rs = await db.session.create({ data: { tokenHash: randomUUID(), userId: regular.id, expiresAt: new Date(Date.now() + 3600_000), mfaVerifiedAt: new Date() } });

    await expect(assignEnterprise(db, { userId: regular.id, sessionId: rs.id }, terms(ctx.organizationId))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(assignEnterprise(db, stale, terms(ctx.organizationId))).rejects.toMatchObject({ code: "FORBIDDEN" });

    const invalid = async (over: Record<string, string>, field: string) =>
      expect(assignEnterprise(db, admin, terms(ctx.organizationId, over))).rejects.toMatchObject({ code: "VALIDATION", details: { [field]: expect.any(String) } });
    await invalid({ validUntil: localDay(-1) }, "validUntil");
    await invalid({ validUntil: localDay(5 * 366 + 2) }, "validUntil");
    await invalid({ validUntil: "2027-02-30" }, "validUntil");
    await invalid({ price: "0" }, "price");
    await invalid({ price: "12,345" }, "price");
    await invalid({ maxGateTeam: "0" }, "maxGateTeam");
    await invalid({ maxActiveEvents: "2.5" }, "maxActiveEvents");
    await invalid({ contractReference: " " }, "contractReference");
    await invalid({ reason: "ok" }, "reason");
    // Hoje é válido (termina à meia-noite, hora da organização).
    await expect(assignEnterprise(db, admin, terms(ctx.organizationId, { validUntil: localDay(0) }))).resolves.toBeTruthy();
    expect(await db.subscription.count()).toBe(1);
  });

  it("substitui uma subscrição em curso; recusa com pagamento por confirmar, organização suspensa ou limites abaixo da utilização", async () => {
    const admin = await superAdmin();

    const paying = await createOrgWithUser();
    await db.organization.update({ where: { id: paying.organizationId }, data: { trialEndsAt: new Date(Date.now() - 1000) } });
    await subscribe(db, paying, mock, ask("STARTER"));
    await changePlan(db, paying, mock, { plan: "STARTER", interval: "ANNUAL", idempotencyKey: randomUUID() }); // mudança marcada
    const result = await assignEnterprise(db, admin, terms(paying.organizationId));
    expect(result.replacedPlan).toBe("Starter");
    expect(await db.subscription.findUniqueOrThrow({ where: { organizationId: paying.organizationId } })).toMatchObject({
      plan: "ENTERPRISE",
      scheduledPlan: null,
      scheduledInterval: null,
      cancelAtPeriodEnd: false,
    });
    const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: paying.organizationId, action: "platform.enterprise_assigned" } });
    expect(audit.metadata).toMatchObject({ replaced: { plan: "STARTER", interval: "MONTHLY" } });

    const pending = await createOrgWithUser();
    await db.organization.update({ where: { id: pending.organizationId }, data: { trialEndsAt: new Date(Date.now() - 1000) } });
    const silent = () => ({ name: "stub", charge: async () => Promise.reject(new Error("timeout")) }) as SubscriptionBillingGateway;
    await subscribe(db, pending, silent, ask("BUSINESS"));
    await expect(assignEnterprise(db, admin, terms(pending.organizationId))).rejects.toMatchObject({ message: expect.stringContaining("por confirmar") });

    const suspended = await createOrgWithUser();
    await db.organization.update({ where: { id: suspended.organizationId }, data: { status: "SUSPENDED" } });
    await expect(assignEnterprise(db, admin, terms(suspended.organizationId))).rejects.toMatchObject({ message: expect.stringContaining("suspensa") });

    const busy = await createOrgWithUser();
    await createPublishedEvent(busy);
    await createPublishedEvent(busy);
    await expect(assignEnterprise(db, admin, terms(busy.organizationId, { maxActiveEvents: "1" }))).rejects.toMatchObject({
      message: expect.stringContaining("tem 2 eventos publicados"),
    });
    expect(await db.subscription.count({ where: { organizationId: busy.organizationId } })).toBe(0);

    await expect(assignEnterprise(db, admin, terms(randomUUID()))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("o organizador vê o contrato mas não o muda, não o cancela nem o paga", async () => {
    const ctx = await createOrgWithUser();
    await assignEnterprise(db, await superAdmin(), terms(ctx.organizationId));

    await expect(changePlan(db, ctx, mock, ask("BUSINESS"))).rejects.toMatchObject({ message: expect.stringContaining("gerido por contrato") });
    await expect(setCancelAtPeriodEnd(db, ctx, true)).rejects.toMatchObject({ message: expect.stringContaining("gerido por contrato") });
    await expect(payOverdueNow(db, ctx, mock)).rejects.toMatchObject({ message: expect.stringContaining("gerido por contrato") });
    await expect(subscribe(db, ctx, mock, ask("STARTER"))).rejects.toMatchObject({ message: expect.stringContaining("contrato Enterprise") });

    const overview = await getSubscriptionOverview(db, ctx);
    expect(overview.entitlement.plan).toBe("ENTERPRISE");
    expect(overview.nextRenewal).toBeNull();
    expect(overview.subscription?.contractReference).toBe("CT-2027/014");
  });

  it("no fim do contrato nunca cobra: 7 dias de tolerância, renovação pela plataforma ou fim pelo worker com email", async () => {
    const ctx = await createOrgWithUser();
    const admin = await superAdmin();
    await assignEnterprise(db, admin, terms(ctx.organizationId, { maxActiveEvents: "5" }));
    const billing = recordingBilling();

    // Expirado há 1 dia: continua a vender; o worker não toca.
    await expireContract(ctx, 1);
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({ state: "PAST_DUE", plan: "ENTERPRISE", canSell: true, limits: { maxActiveEvents: 5 } });
    expect(await processDueSubscriptions(db, billing)).toMatchObject({ renewed: 0, failed: 0, ended: 0 });

    // A plataforma renova durante a tolerância.
    await updateEnterprise(db, admin, terms(ctx.organizationId, { validUntil: localDay(30), contractReference: "CT-2027/014-A1", maxActiveEvents: "8" }));
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({ state: "ACTIVE", limits: { maxActiveEvents: 8 } });
    const updated = await db.auditLog.findFirstOrThrow({ where: { organizationId: ctx.organizationId, action: "platform.enterprise_updated" } });
    expect(updated.metadata).toMatchObject({ before: { contractReference: "CT-2027/014", maxActiveEvents: 5 }, after: { contractReference: "CT-2027/014-A1", maxActiveEvents: 8 } });

    // Sem renovação: acabada a tolerância, o worker termina-o.
    await expireContract(ctx, 8);
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({ state: "ENDED", canSell: false });
    expect(await processDueSubscriptions(db, billing)).toMatchObject({ ended: 1, renewed: 0, failed: 0 });
    expect(billing.calls).toBe(0);
    expect(await db.subscriptionCharge.count()).toBe(0);
    expect(await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } })).toMatchObject({ status: "ENDED" });
    const ended = await db.auditLog.findFirstOrThrow({ where: { organizationId: ctx.organizationId, action: "subscription.ended" } });
    expect(ended.metadata).toMatchObject({ reason: "contract_expired", plan: "ENTERPRISE" });

    const email = await db.emailMessage.findFirstOrThrow({ where: { organizationId: ctx.organizationId, template: "SUBSCRIPTION_ENDED" } });
    expect(email.subject).toBe("O contrato Enterprise terminou");
    const rendered = await renderEmail(db, email, { appUrl: "https://bilhetes.exemplo.test", linkSecret: ORDER_SECRET });
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    expect(rendered.content.text).toContain("chegou ao fim e não foi renovado");

    // Já não se altera; a organização pode subscrever na aplicação e a linha deixa de ter dados do contrato.
    await expect(updateEnterprise(db, admin, terms(ctx.organizationId))).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(subscribe(db, ctx, mock, ask("STARTER"))).resolves.toMatchObject({ status: "SUCCEEDED" });
    expect(await db.subscription.findUniqueOrThrow({ where: { organizationId: ctx.organizationId } })).toMatchObject({
      plan: "STARTER",
      contractReference: null,
      maxActiveEvents: null,
      maxGateTeam: null,
    });
  });

  it("terminar já fecha as vendas, fica auditado e permite um contrato novo", async () => {
    const ctx = await createOrgWithUser();
    const admin = await superAdmin();
    await assignEnterprise(db, admin, terms(ctx.organizationId));
    await expect(endEnterprise(db, admin, { organizationId: ctx.organizationId, reason: "x" })).rejects.toMatchObject({ code: "VALIDATION" });

    await endEnterprise(db, admin, { organizationId: ctx.organizationId, reason: "Incumprimento do contrato" });
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({ state: "ENDED", canSell: false });
    const actions = (await db.auditLog.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["platform.enterprise_assigned", "subscription.ended", "platform.enterprise_ended"]));
    const ended = await db.auditLog.findFirstOrThrow({ where: { organizationId: ctx.organizationId, action: "subscription.ended" } });
    expect(ended).toMatchObject({ actorUserId: admin.userId, metadata: { reason: "contract_terminated" } });
    const email = await db.emailMessage.findFirstOrThrow({ where: { organizationId: ctx.organizationId, template: "SUBSCRIPTION_ENDED" } });
    expect(email.params).toMatchObject({ reason: "contract_terminated" });

    await expect(endEnterprise(db, admin, { organizationId: ctx.organizationId, reason: "Outra vez, por engano" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(updateEnterprise(db, admin, terms(ctx.organizationId))).rejects.toMatchObject({ code: "CONFLICT" });
    await assignEnterprise(db, admin, terms(ctx.organizationId, { contractReference: "CT-2027/020" }));
    expect(await loadEntitlement(db, ctx.organizationId)).toMatchObject({ state: "ACTIVE", plan: "ENTERPRISE" });
    // Cada fim tem o seu email, mesmo reutilizando a linha da subscrição.
    await endEnterprise(db, admin, { organizationId: ctx.organizationId, reason: "Fim antecipado acordado" });
    expect(await db.emailMessage.count({ where: { organizationId: ctx.organizationId, template: "SUBSCRIPTION_ENDED" } })).toBe(2);
  });

  it("a base de dados recusa estados incoerentes do contrato", async () => {
    const ctx = await createOrgWithUser();
    await assignEnterprise(db, await superAdmin(), terms(ctx.organizationId));
    const where = { organizationId: ctx.organizationId };
    await expect(db.subscription.update({ where, data: { contractReference: null } })).rejects.toThrow();
    await expect(db.subscription.update({ where, data: { cancelAtPeriodEnd: true } })).rejects.toThrow();
    await expect(db.subscription.update({ where, data: { maxGateTeam: 0 } })).rejects.toThrow();
    await expect(db.subscription.update({ where, data: { plan: "BUSINESS" } })).rejects.toThrow();
  });
});

/* ------------------------------------------------------ avisos (ADR-0021) */

const EMAIL_DEPS = { appUrl: "https://bilhetes.exemplo.test", linkSecret: ORDER_SECRET };

async function setContractEnd(organizationId: string, end: Date) {
  await db.subscription.update({
    where: { organizationId },
    data: { currentPeriodStart: new Date(end.getTime() - 90 * DAY), currentPeriodEnd: end },
  });
}

async function renderText(id: string) {
  const msg = await db.emailMessage.findUniqueOrThrow({ where: { id } });
  return renderEmail(db, msg, EMAIL_DEPS);
}

describe("Enterprise — avisos do fim do contrato", () => {
  it("avisa a 30, 7 e 1 dia e uma vez na tolerância; só quem trata do dinheiro e uma vez por janela", async () => {
    const ctx = await createOrgWithUser();
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    await addMember(ctx, "GATE_OPERATOR");
    const admin = await superAdmin();
    await assignEnterprise(db, admin, terms(ctx.organizationId));
    expect(await queueEnterpriseContractNotices(db)).toBe(0); // longe do fim

    const end = new Date(Date.now() + 20 * DAY);
    await setContractEnd(ctx.organizationId, end);
    expect(await queueEnterpriseContractNotices(db)).toBe(2);
    expect(await queueEnterpriseContractNotices(db)).toBe(0);
    const first = await db.emailMessage.findMany({ where: { template: "ENTERPRISE_CONTRACT_ENDING" } });
    expect(first.map((m) => m.toEmail).sort()).toEqual([ctx.userEmail, finance.userEmail].map((e) => e.toLowerCase()).sort());
    expect(first[0].subject).toBe("O contrato Enterprise está a terminar");
    const soon = await renderText(first[0].id);
    if (!("content" in soon)) throw new Error("esperava conteúdo");
    expect(soon.content.subject).toMatch(/^O contrato Enterprise é válido até /);
    expect(soon.content.text).toContain("inclusive, e não se renova sozinho");
    expect(soon.content.text).toContain("Contrato: CT-2027/014");
    expect(soon.content.text).toContain("https://bilhetes.exemplo.test/app/plano");

    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() - 5 * DAY))).toBe(2); // 7 dias
    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() - 12 * 3600_000))).toBe(2); // 1 dia
    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() - 6 * 3600_000))).toBe(0);
    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() + DAY))).toBe(2); // tolerância
    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() + 3 * DAY))).toBe(0);
    expect(await queueEnterpriseContractNotices(db, new Date(end.getTime() + 8 * DAY))).toBe(0); // já devia ter terminado

    const keys = (await db.emailMessage.findMany({ where: { template: "ENTERPRISE_CONTRACT_ENDING" }, select: { params: true } })).map(
      (m) => (m.params as { window: string }).window,
    );
    expect(keys.sort()).toEqual(["1d", "1d", "30d", "30d", "7d", "7d", "expired", "expired"]);

    const expired = await db.emailMessage.findFirstOrThrow({ where: { template: "ENTERPRISE_CONTRACT_ENDING", subject: "O contrato Enterprise expirou" } });
    // O contrato ainda tem a mesma validade: o aviso de tolerância sai (o worker é que decide quando).
    const late = await renderText(expired.id);
    if (!("content" in late)) throw new Error("esperava conteúdo");
    expect(late.content.subject).toBe("O contrato Enterprise expirou");
    expect(late.content.text).toContain("ainda não foi renovado");
    expect(late.content.text).toContain("A bilheteira continua aberta até");
  });

  it("renovar volta a armar os avisos e os pendentes deixam de sair; terminado ou suspenso, não avisa", async () => {
    const ctx = await createOrgWithUser();
    const admin = await superAdmin();
    await assignEnterprise(db, admin, terms(ctx.organizationId));
    await setContractEnd(ctx.organizationId, new Date(Date.now() + 20 * DAY));
    expect(await queueEnterpriseContractNotices(db)).toBe(1);
    const stale = await db.emailMessage.findFirstOrThrow({ where: { template: "ENTERPRISE_CONTRACT_ENDING" } });

    // Renovado para outra data ainda dentro dos 30 dias: o aviso antigo é saltado e sai um novo.
    await updateEnterprise(db, admin, terms(ctx.organizationId, { validUntil: localDay(25) }));
    expect(await renderText(stale.id)).toEqual({ skip: "O contrato foi renovado, alterado ou terminou." });
    expect(await queueEnterpriseContractNotices(db)).toBe(1);
    const fresh = await db.emailMessage.findFirstOrThrow({ where: { template: "ENTERPRISE_CONTRACT_ENDING", id: { not: stale.id } } });
    expect("content" in (await renderText(fresh.id))).toBe(true);

    // Terminado pela plataforma: o pendente é saltado e não há mais avisos.
    await endEnterprise(db, admin, { organizationId: ctx.organizationId, reason: "Cliente rescindiu o contrato" });
    expect(await renderText(fresh.id)).toEqual({ skip: "O contrato foi renovado, alterado ou terminou." });
    expect(await queueEnterpriseContractNotices(db, new Date(Date.now() + 24 * DAY))).toBe(0);

    // Organização suspensa: não recebe avisos de renovação.
    const other = await createOrgWithUser();
    await assignEnterprise(db, admin, terms(other.organizationId));
    await setContractEnd(other.organizationId, new Date(Date.now() + 3 * DAY));
    await db.organization.update({ where: { id: other.organizationId }, data: { status: "SUSPENDED" } });
    expect(await queueEnterpriseContractNotices(db)).toBe(0);
  });

  it("a plataforma vê os contratos a terminar e os expirados, os mais urgentes primeiro", async () => {
    const admin = await superAdmin();
    const make = async (offsetDays: number) => {
      const ctx = await createOrgWithUser();
      await assignEnterprise(db, admin, terms(ctx.organizationId));
      await setContractEnd(ctx.organizationId, new Date(Date.now() + offsetDays * DAY));
      return ctx.organizationId;
    };
    const soon = await make(20);
    const expired = await make(-2);
    await make(200); // longe do fim
    await make(-9); // tolerância acabada (o worker termina-o)
    await createOrgWithUser(); // sem contrato

    const list = await listEnterpriseContractsEnding(db);
    expect(list.map((c) => c.organizationId)).toEqual([expired, soon]);
    expect(list[0]).toMatchObject({ expired: true, contractReference: "CT-2027/014", suspended: false, timezone: TZ });
    expect(list[1]).toMatchObject({ expired: false });
    expect(list[0].graceEndsAt.getTime() - list[0].periodEnd.getTime()).toBe(7 * DAY);
  });
});
