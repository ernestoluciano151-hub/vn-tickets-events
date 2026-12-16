import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { authenticate } from "@/modules/identity/application/auth";
import { checkPasswordResetToken, PASSWORD_RESET_TTL_MS, requestPasswordReset, resetPassword } from "@/modules/identity/application/password-reset";
import { passwordResetToken } from "@/modules/identity/domain/password-reset-token";
import { hashPassword } from "@/modules/identity/infrastructure/password";
import {
  EMAIL_MAX_ATTEMPTS,
  getEmailForPlatform,
  processEmailQueue,
  queueTrialEndingNotices,
  renderEmail,
  retryEmail,
} from "@/modules/notifications/application/emails";
import type { EmailGateway, SendResult } from "@/modules/notifications/domain/email-gateway";
import { MockEmailGateway } from "@/modules/notifications/infrastructure/mock-email-gateway";
import { requestBuyerRefund, rejectRefundRequest } from "@/modules/payments/application/refunds";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import type { PlatformActor } from "@/modules/platform/application/admin";
import { verifyOrderAccessToken } from "@/modules/ticketing/application/order-access";
import {
  addMember,
  createOrgWithUser,
  createPublishedEvent,
  db,
  gateway,
  ORDER_SECRET,
  purchase,
  resetDb,
  signer,
  WEBHOOK_SECRET,
} from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const DAY = 86_400_000;
const deps = { appUrl: "https://bilhetes.exemplo.test", linkSecret: ORDER_SECRET };
const mock = () => new MockEmailGateway();

function stubEmail(respond: (n: number) => SendResult | Error): (() => EmailGateway) & { keys: string[] } {
  const keys: string[] = [];
  const gw: EmailGateway = {
    name: "stub",
    simulated: true,
    async send(email) {
      keys.push(email.idempotencyKey);
      const r = respond(keys.length);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return Object.assign(() => gw, { keys });
}

async function createPlatformAdmin(): Promise<PlatformActor> {
  const user = await db.user.create({
    data: { email: `admin-${randomUUID().slice(0, 8)}@exemplo.test`, name: "Admin", passwordHash: "x", isSuperAdmin: true },
  });
  await db.userMfa.create({ data: { userId: user.id, enabledAt: new Date(), totpSecretEnc: "enc-de-teste" } });
  const session = await db.session.create({
    data: { tokenHash: randomUUID(), userId: user.id, expiresAt: new Date(Date.now() + DAY), mfaVerifiedAt: new Date() },
  });
  return { userId: user.id, sessionId: session.id };
}

/** Utilizador com password conhecida (para provar que a recuperação muda a password). */
async function userWithPassword(email = `pessoa-${randomUUID().slice(0, 6)}@exemplo.test`) {
  const user = await db.user.create({ data: { email, name: "Pessoa Teste", passwordHash: await hashPassword("password-antiga-123") } });
  return user;
}

/** Recupera o token tal como o email o mostraria (o pedido mais recente do utilizador). */
async function latestResetToken(userId: string): Promise<string> {
  const reset = await db.passwordReset.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } });
  return passwordResetToken(ORDER_SECRET, reset.id);
}

describe("emails — bilhetes do pedido", () => {
  it("o pagamento confirmado põe um email na fila (uma vez) e o envio simulado entrega-o com o link do pedido", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { priceMinor: 9500n });
    const order = await purchase(event.slug, batch.id, 2);

    // Reenvio do mesmo webhook: não duplica o email.
    const hook = buildMockWebhook(WEBHOOK_SECRET, {
      type: "payment.succeeded",
      providerReference: order.payment.providerReference ?? "",
      amountMinor: order.payment.amountMinor,
      currency: order.payment.currency,
    });
    await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);

    const queued = await db.emailMessage.findMany();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      template: "ORDER_TICKETS",
      toEmail: "comprador@exemplo.test",
      status: "PENDING",
      organizationId: ctx.organizationId,
      params: { orderId: order.orderId },
    });
    // A fila não guarda o corpo nem o link.
    expect(JSON.stringify(queued[0].params)).not.toContain("?k=");

    expect(await processEmailQueue(db, mock, deps)).toMatchObject({ sent: 1, failed: 0, retried: 0 });
    const sent = await db.emailMessage.findUniqueOrThrow({ where: { id: queued[0].id } });
    expect(sent).toMatchObject({ status: "SENT", attempts: 1, providerMessageId: `mock_email_${sent.id}`, isSimulated: true });
    expect(sent.subject).toContain(event.title);
    expect(await processEmailQueue(db, mock, deps)).toMatchObject({ sent: 0 });

    const rendered = await renderEmail(db, sent, deps);
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    const link = rendered.content.text.match(/https:\/\/bilhetes\.exemplo\.test\/pedido\/(VN-[A-Z0-9-]+)\?k=(\S+)/);
    expect(link?.[1]).toBe(order.orderCode);
    expect(verifyOrderAccessToken(ORDER_SECRET, order.orderId, link?.[2])).toBe(true);
    expect(rendered.content.text).toContain("Bilhetes: 2");
  });

  it("escapa o nome do comprador no HTML", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    await db.order.update({ where: { id: order.orderId }, data: { buyerName: '<script>alert("x")</script>' } });
    const msg = await db.emailMessage.findFirstOrThrow();
    const rendered = await renderEmail(db, msg, deps);
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    expect(rendered.content.html).not.toContain("<script>");
    expect(rendered.content.html).toContain("&lt;script&gt;");
  });
});

describe("emails — envio, falhas e novas tentativas", () => {
  async function oneQueued() {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    await purchase(event.slug, batch.id, 1);
    return db.emailMessage.findFirstOrThrow();
  }

  it("falha temporária: fica por enviar, espera e repete com a mesma chave; ao fim das tentativas fica FAILED", async () => {
    const msg = await oneQueued();
    const flaky = stubEmail(() => new Error("ECONNRESET"));
    const t0 = new Date();
    expect(await processEmailQueue(db, flaky, deps, { now: t0 })).toMatchObject({ retried: 1, sent: 0 });
    let row = await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } });
    expect(row).toMatchObject({ status: "PENDING", attempts: 1, lastError: "ECONNRESET" });
    expect(row.nextAttemptAt.getTime()).toBe(t0.getTime() + 60_000);

    // Antes da hora, não volta a tentar.
    expect(await processEmailQueue(db, flaky, deps, { now: new Date(t0.getTime() + 30_000) })).toMatchObject({ retried: 0 });

    let now = t0;
    for (let i = 2; i <= EMAIL_MAX_ATTEMPTS; i++) {
      row = await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } });
      now = new Date(row.nextAttemptAt.getTime() + 1);
      await processEmailQueue(db, flaky, deps, { now });
    }
    row = await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: EMAIL_MAX_ATTEMPTS, lastError: "ECONNRESET" });
    expect(new Set(flaky.keys)).toEqual(new Set([msg.id]));
    expect(flaky.keys).toHaveLength(EMAIL_MAX_ATTEMPTS);
  });

  it("recusa definitiva do fornecedor: FAILED sem novas tentativas", async () => {
    const msg = await oneQueued();
    await db.emailMessage.update({ where: { id: msg.id }, data: { toEmail: "ninguem@dominio.invalid" } });
    expect(await processEmailQueue(db, mock, deps)).toMatchObject({ failed: 1 });
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } })).toMatchObject({
      status: "FAILED",
      attempts: 1,
      lastError: "Endereço recusado pelo fornecedor (simulado).",
    });
  });

  it("sem fornecedor (EMAIL_MODE=live): nada é tocado", async () => {
    const msg = await oneQueued();
    const none = () => {
      throw new Error("INTEGRATION_DISABLED");
    };
    expect(await processEmailQueue(db, none, deps)).toMatchObject({ unavailable: true, sent: 0 });
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } })).toMatchObject({ status: "PENDING", attempts: 0 });
  });

  it("dois envios em simultâneo não entregam a mesma mensagem duas vezes", async () => {
    await oneQueued();
    const counting = stubEmail((n) => ({ status: "SENT", providerMessageId: `p_${n}` }));
    const [a, b] = await Promise.all([processEmailQueue(db, counting, deps), processEmailQueue(db, counting, deps)]);
    expect(a.sent + b.sent).toBe(1);
    expect(counting.keys).toHaveLength(1);
  });

  it("a plataforma vê o conteúdo simulado (auditado) e volta a pôr na fila um email falhado", async () => {
    const msg = await oneQueued();
    const admin = await createPlatformAdmin();
    await db.emailMessage.update({ where: { id: msg.id }, data: { toEmail: "x@y.invalid" } });
    await processEmailQueue(db, mock, deps);

    const view = await getEmailForPlatform(db, admin, msg.id, { ...deps, simulated: true });
    expect(view.content?.subject).toContain("Os seus bilhetes");
    expect(await db.auditLog.count({ where: { action: "platform.email_viewed", entityId: msg.id } })).toBe(1);
    expect((await getEmailForPlatform(db, admin, msg.id, { ...deps, simulated: false })).content).toBeNull();

    const ctx = await createOrgWithUser();
    await expect(retryEmail(db, { userId: ctx.userId, sessionId: ctx.sessionId }, msg.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await retryEmail(db, admin, msg.id);
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: msg.id } })).toMatchObject({ status: "PENDING", attempts: 0 });
    await expect(retryEmail(db, admin, msg.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await db.emailMessage.update({ where: { id: msg.id }, data: { toEmail: "comprador@exemplo.test" } });
    expect(await processEmailQueue(db, mock, deps)).toMatchObject({ sent: 1 });
  });
});

describe("recuperação de password", () => {
  it("email desconhecido: a mesma resposta e nada fica registado", async () => {
    await expect(requestPasswordReset(db, { email: "nao-existe@exemplo.test" })).resolves.toBeUndefined();
    expect(await db.passwordReset.count()).toBe(0);
    expect(await db.emailMessage.count()).toBe(0);
    await expect(requestPasswordReset(db, { email: "isto não é email" })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("o link define a nova password, termina as sessões, é de uso único e avisa o utilizador", async () => {
    const user = await userWithPassword("Pessoa@Exemplo.test".toLowerCase());
    await db.session.create({ data: { tokenHash: randomUUID(), userId: user.id, expiresAt: new Date(Date.now() + DAY) } });
    await requestPasswordReset(db, { email: "  PESSOA@exemplo.test " });

    const queued = await db.emailMessage.findFirstOrThrow({ where: { template: "PASSWORD_RESET" } });
    expect(queued.toEmail).toBe("pessoa@exemplo.test");
    expect(JSON.stringify(queued.params)).not.toMatch(/\./); // só o id do pedido, sem token
    const rendered = await renderEmail(db, queued, deps);
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    const token = await latestResetToken(user.id);
    expect(rendered.content.text).toContain(`https://bilhetes.exemplo.test/recuperar/${token}`);

    await expect(checkPasswordResetToken(db, ORDER_SECRET, token)).resolves.toEqual({ email: "pessoa@exemplo.test" });
    await expect(resetPassword(db, ORDER_SECRET, token, { password: "curta", confirm: "curta" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      resetPassword(db, ORDER_SECRET, token, { password: "password-nova-12345", confirm: "outra-password-123" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    await resetPassword(db, ORDER_SECRET, token, { password: "password-nova-12345", confirm: "password-nova-12345" });
    await expect(authenticate(db, { email: user.email, password: "password-nova-12345" })).resolves.toEqual({ userId: user.id });
    await expect(authenticate(db, { email: user.email, password: "password-antiga-123" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await db.session.count({ where: { userId: user.id } })).toBe(0);

    await expect(
      resetPassword(db, ORDER_SECRET, token, { password: "terceira-password-1", confirm: "terceira-password-1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(checkPasswordResetToken(db, ORDER_SECRET, token)).rejects.toMatchObject({ code: "NOT_FOUND" });

    const changed = await db.emailMessage.findFirstOrThrow({ where: { template: "PASSWORD_CHANGED" } });
    expect(changed.toEmail).toBe(user.email);
    expect(await db.auditLog.count({ where: { action: "auth.password_reset", entityId: user.id } })).toBe(1);

    // O email do link já usado não é entregue (o link deixou de servir).
    expect(await processEmailQueue(db, mock, deps)).toMatchObject({ sent: 1, failed: 1 });
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({
      status: "FAILED",
      lastError: "O link expirou ou foi substituído antes do envio.",
    });
  });

  it("um pedido novo invalida o anterior; links adulterados ou expirados são recusados", async () => {
    const user = await userWithPassword();
    const t0 = new Date(Date.now() - 5000);
    await requestPasswordReset(db, { email: user.email }, t0);
    const first = await latestResetToken(user.id);
    await requestPasswordReset(db, { email: user.email }, new Date(t0.getTime() + 1000));
    const second = await latestResetToken(user.id);
    expect(second).not.toBe(first);
    const strong = { password: "password-nova-12345", confirm: "password-nova-12345" };
    await expect(resetPassword(db, ORDER_SECRET, first, strong)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(resetPassword(db, ORDER_SECRET, `${second}x`, strong)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(resetPassword(db, "outro-segredo-".padEnd(40, "z"), second, strong)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const late = new Date(t0.getTime() + 1000 + PASSWORD_RESET_TTL_MS + 1);
    await expect(resetPassword(db, ORDER_SECRET, second, strong, late)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(resetPassword(db, ORDER_SECRET, second, strong)).resolves.toEqual({ userId: user.id });
  });

  it("dois envios simultâneos do mesmo link: só um muda a password", async () => {
    const user = await userWithPassword();
    await requestPasswordReset(db, { email: user.email });
    const token = await latestResetToken(user.id);
    const results = await Promise.allSettled([
      resetPassword(db, ORDER_SECRET, token, { password: "password-um-123456", confirm: "password-um-123456" }),
      resetPassword(db, ORDER_SECRET, token, { password: "password-dois-12345", confirm: "password-dois-12345" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.emailMessage.count({ where: { template: "PASSWORD_CHANGED" } })).toBe(1);
  });
});

describe("emails — avisos", () => {
  it("reembolso recusado: o comprador recebe o motivo", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const order = await purchase(event.slug, batch.id, 1);
    const { refundId } = await requestBuyerRefund(db, order.orderId, {
      ticketIds: [order.tickets[0].id],
      reason: "Não vou poder estar presente",
      idempotencyKey: randomUUID(),
    });
    await rejectRefundRequest(db, ctx, refundId, { reason: "Fora da política de reembolsos" });
    const msg = await db.emailMessage.findFirstOrThrow({ where: { template: "REFUND_REJECTED" } });
    expect(msg.toEmail).toBe("comprador@exemplo.test");
    const rendered = await renderEmail(db, msg, deps);
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    expect(rendered.content.text).toContain("Motivo: Fora da política de reembolsos");
  });

  it("fim do experimental: avisa os organizadores ativos a 7 dias e a 1 dia, uma vez por janela", async () => {
    const ctx = await createOrgWithUser();
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    const second = await addMember(ctx, "ORGANIZER");
    const suspended = await addMember(ctx, "ORGANIZER");
    await db.membership.updateMany({ where: { userId: suspended.userId }, data: { suspendedAt: new Date() } });
    const ends = new Date(Date.now() + 5 * DAY);
    await db.organization.update({ where: { id: ctx.organizationId }, data: { trialEndsAt: ends } });
    const other = await createOrgWithUser(); // experimental ainda longe do fim

    expect(await queueTrialEndingNotices(db)).toBe(2);
    expect(await queueTrialEndingNotices(db)).toBe(0);
    const to = (await db.emailMessage.findMany({ where: { template: "TRIAL_ENDING" } })).map((m) => m.toEmail).sort();
    expect(to).toEqual([ctx.userEmail, second.userEmail].map((e) => e.toLowerCase()).sort());
    expect(to).not.toContain(finance.userEmail.toLowerCase());
    expect(await db.emailMessage.count({ where: { organizationId: other.organizationId } })).toBe(0);

    expect(await queueTrialEndingNotices(db, new Date(ends.getTime() - 12 * 3600_000))).toBe(2);
    const msg = await db.emailMessage.findFirstOrThrow({ where: { template: "TRIAL_ENDING" } });
    const rendered = await renderEmail(db, msg, deps);
    if (!("content" in rendered)) throw new Error("esperava conteúdo");
    expect(rendered.content.text).toContain("https://bilhetes.exemplo.test/app/plano");

    // Se entretanto subscreveu, o aviso pendente já não sai.
    await db.organization.update({ where: { id: ctx.organizationId }, data: { status: "ACTIVE" } });
    expect(await renderEmail(db, msg, deps)).toEqual({ skip: "A organização já subscreveu um plano." });
  });
});
