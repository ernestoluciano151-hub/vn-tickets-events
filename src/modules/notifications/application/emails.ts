import type { EmailMessage, EmailTemplate, MembershipRole, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { invitationToken, passwordResetToken } from "@/modules/identity/domain/password-reset-token";
import { ROLE_LABELS } from "@/modules/identity/domain/permissions";
import { PAST_DUE_GRACE_MS } from "@/modules/subscriptions/domain/plans";
import { orderAccessToken } from "@/modules/ticketing/application/order-access";
import { assertPlatformAccess, type PlatformActor } from "@/modules/platform/application/admin";
import { AppError } from "@/shared/domain/errors";
import { type CurrencyCode, formatMoney, money } from "@/shared/domain/money";
import { formatDateRange, formatInZone } from "@/shared/domain/time";
import { recordAudit } from "@/shared/infrastructure/audit";
import type { DbClient } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import type { EmailGateway } from "../domain/email-gateway";
import * as T from "../domain/templates";
import { isEmailSimulated } from "../infrastructure/registry";

/**
 * Fila de emails transacionais (ADR-0018).
 *
 * - `queue*` corre na transação do facto de negócio: o email existe se e só se o facto existe.
 *   A chave `dedupe_key` torna a fila idempotente (reenvios de webhooks, repetições do worker).
 * - A linha não guarda o corpo nem segredos; o conteúdo é gerado no envio (`renderEmail`).
 * - `processEmailQueue` (worker) reserva as mensagens com SKIP LOCKED, envia fora de qualquer
 *   transação e repete as falhas temporárias com espera crescente.
 */

/** Dependências para gerar links: URL público e o segredo de onde derivam os tokens. */
export interface EmailRenderDeps {
  appUrl: string;
  linkSecret: string;
}

export const EMAIL_MAX_ATTEMPTS = 8;
/** Espera depois de cada falha temporária (a 8.ª falha marca a mensagem como FAILED). */
export const EMAIL_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000];
/** Reserva de uma mensagem durante o envio (outro processo não a apanha). */
const CLAIM_LEASE_MS = 5 * 60_000;

/* --------------------------------------------------------------------------- Fila */

interface QueueInput {
  template: EmailTemplate;
  toEmail: string;
  subject: string;
  params: Prisma.InputJsonObject;
  dedupeKey: string;
  organizationId?: string | null;
}

async function queueEmail(client: DbClient, input: QueueInput): Promise<number> {
  // ON CONFLICT DO NOTHING: não aborta a transação do facto de negócio quando já está na fila.
  const { count } = await client.emailMessage.createMany({
    data: [
      {
        template: input.template,
        toEmail: input.toEmail.trim().toLowerCase(),
        subject: input.subject.slice(0, 200),
        params: input.params,
        dedupeKey: input.dedupeKey,
        organizationId: input.organizationId ?? null,
        isSimulated: isEmailSimulated(),
      },
    ],
    skipDuplicates: true,
  });
  return count;
}

/** Membros ativos da organização com um dos papéis (destinatários dos avisos). */
async function organizationRecipients(client: DbClient, organizationId: string, roles: MembershipRole[]) {
  const members = await client.membership.findMany({
    where: { organizationId, role: { in: roles }, suspendedAt: null },
    select: { user: { select: { id: true, email: true } } },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  return members.map((m) => m.user);
}

const MANAGERS: MembershipRole[] = ["ORGANIZER"];
const MONEY_PEOPLE: MembershipRole[] = ["ORGANIZER", "FINANCE_OFFICER"];

async function queueOrganizationNotice(
  client: DbClient,
  input: { organizationId: string; template: EmailTemplate; subject: string; key: string; params: Prisma.InputJsonObject; roles: MembershipRole[] },
): Promise<number> {
  let queued = 0;
  for (const user of await organizationRecipients(client, input.organizationId, input.roles)) {
    queued += await queueEmail(client, {
      template: input.template,
      toEmail: user.email,
      subject: input.subject,
      params: { ...input.params, userId: user.id },
      dedupeKey: `${input.key}:${user.id}`,
      organizationId: input.organizationId,
    });
  }
  return queued;
}

export async function queuePasswordResetEmail(client: DbClient, reset: { id: string; userId: string; email: string }): Promise<void> {
  await queueEmail(client, {
    template: "PASSWORD_RESET",
    toEmail: reset.email,
    subject: "Recuperar a password",
    params: { resetId: reset.id },
    dedupeKey: `password-reset:${reset.id}`,
  });
}

export async function queuePasswordChangedEmail(client: DbClient, user: { id: string; email: string }, at: Date): Promise<void> {
  await queueEmail(client, {
    template: "PASSWORD_CHANGED",
    toEmail: user.email,
    subject: "A sua password foi alterada",
    params: { userId: user.id, at: at.toISOString() },
    dedupeKey: `password-changed:${user.id}:${at.toISOString()}`,
  });
}

/**
 * Convite para a equipa. `resend` cria uma nova mensagem (o organizador pediu outro envio); sem
 * ele, a chave do convite impede duplicados. O link é derivado do id do convite no envio.
 */
export async function queueInvitationEmail(client: DbClient, invitationId: string, resend?: Date): Promise<number> {
  const inv = await client.invitation.findUniqueOrThrow({
    where: { id: invitationId },
    select: { id: true, email: true, organizationId: true, organization: { select: { name: true } } },
  });
  return queueEmail(client, {
    template: "TEAM_INVITATION",
    toEmail: inv.email,
    subject: `Convite para a equipa de ${inv.organization.name}`,
    params: { invitationId: inv.id },
    dedupeKey: resend ? `team-invitation:${inv.id}:${resend.toISOString()}` : `team-invitation:${inv.id}`,
    organizationId: inv.organizationId,
  });
}

export async function queueOrderTicketsEmail(client: DbClient, orderId: string): Promise<void> {
  const order = await client.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { id: true, organizationId: true, buyerEmail: true, event: { select: { title: true } } },
  });
  await queueEmail(client, {
    template: "ORDER_TICKETS",
    toEmail: order.buyerEmail,
    subject: `Os seus bilhetes: ${order.event.title}`,
    params: { orderId: order.id },
    dedupeKey: `order-tickets:${order.id}`,
    organizationId: order.organizationId,
  });
}

export async function queueRefundEmail(client: DbClient, refundId: string, outcome: "SUCCEEDED" | "REJECTED"): Promise<void> {
  const refund = await client.refund.findUniqueOrThrow({
    where: { id: refundId },
    select: { id: true, organizationId: true, order: { select: { buyerEmail: true, event: { select: { title: true } } } } },
  });
  await queueEmail(client, {
    template: outcome === "SUCCEEDED" ? "REFUND_SUCCEEDED" : "REFUND_REJECTED",
    toEmail: refund.order.buyerEmail,
    subject: `${outcome === "SUCCEEDED" ? "Reembolso concluído" : "Pedido de reembolso recusado"}: ${refund.order.event.title}`,
    params: { refundId: refund.id },
    dedupeKey: `refund-${outcome.toLowerCase()}:${refund.id}`,
    organizationId: refund.organizationId,
  });
}

export async function queueSubscriptionRenewalFailedEmail(client: DbClient, charge: { id: string; organizationId: string }): Promise<void> {
  await queueOrganizationNotice(client, {
    organizationId: charge.organizationId,
    template: "SUBSCRIPTION_RENEWAL_FAILED",
    subject: "Não foi possível renovar a subscrição",
    key: `subscription-renewal-failed:${charge.id}`,
    params: { chargeId: charge.id },
    roles: MONEY_PEOPLE,
  });
}

/** Motivo guardado nos parâmetros: a linha da subscrição pode ser reutilizada antes de o email sair. */
export type SubscriptionEndedReason = "cancelled" | "unpaid" | "contract_expired" | "contract_terminated";

export async function queueSubscriptionEndedEmail(
  client: DbClient,
  sub: { id: string; organizationId: string },
  reason: SubscriptionEndedReason,
  endedAt: Date,
): Promise<void> {
  const contract = reason === "contract_expired" || reason === "contract_terminated";
  await queueOrganizationNotice(client, {
    organizationId: sub.organizationId,
    template: "SUBSCRIPTION_ENDED",
    subject: contract ? "O contrato Enterprise terminou" : "A subscrição terminou",
    // A linha da subscrição é reutilizada (subscrever de novo): o fim de cada período tem a sua chave.
    key: `subscription-ended:${sub.id}:${endedAt.toISOString()}`,
    params: { subscriptionId: sub.id, reason },
    roles: MONEY_PEOPLE,
  });
}

export async function queuePayoutEmail(client: DbClient, payout: { id: string; organizationId: string }, outcome: "PAID" | "REJECTED"): Promise<void> {
  await queueOrganizationNotice(client, {
    organizationId: payout.organizationId,
    template: outcome === "PAID" ? "PAYOUT_PAID" : "PAYOUT_REJECTED",
    subject: outcome === "PAID" ? "Levantamento pago" : "Levantamento recusado",
    key: `payout-${outcome.toLowerCase()}:${payout.id}`,
    params: { payoutId: payout.id },
    roles: MONEY_PEOPLE,
  });
}

/** Avisos do fim do período experimental: 7 dias e 1 dia antes. */
export const TRIAL_NOTICE_WINDOWS = [
  { key: "7d", withinMs: 7 * 86400_000 },
  { key: "1d", withinMs: 86400_000 },
] as const;

/**
 * Põe na fila os avisos de fim do experimental das organizações que ainda não subscreveram.
 * Corre no worker; a chave inclui a data de fim e a janela, por isso cada aviso sai uma vez.
 */
export async function queueTrialEndingNotices(db: PrismaClient, now = new Date()): Promise<number> {
  const orgs = await db.organization.findMany({
    where: {
      status: "TRIAL",
      subscription: null,
      trialEndsAt: { gt: now, lte: new Date(now.getTime() + TRIAL_NOTICE_WINDOWS[0].withinMs) },
    },
    select: { id: true, trialEndsAt: true },
    take: 500,
  });
  let queued = 0;
  for (const org of orgs) {
    const left = org.trialEndsAt!.getTime() - now.getTime();
    // A janela mais curta em que já se está (1 dia ganha a 7 dias).
    const window = [...TRIAL_NOTICE_WINDOWS].reverse().find((w) => left <= w.withinMs)!;
    queued += await queueOrganizationNotice(db, {
      organizationId: org.id,
      template: "TRIAL_ENDING",
      subject: "O período experimental está a terminar",
      key: `trial-ending:${org.id}:${org.trialEndsAt!.toISOString()}:${window.key}`,
      params: { organizationId: org.id, window: window.key },
      roles: MANAGERS,
    });
  }
  return queued;
}

/**
 * Avisos do contrato Enterprise (ADR-0021): 30, 7 e 1 dia antes do fim e, depois, uma vez na
 * tolerância. Sem renovação automática, é o aviso que lembra a organização de pedir a renovação.
 */
export const ENTERPRISE_NOTICE_WINDOWS = [
  { key: "30d", withinMs: 30 * 86400_000 },
  { key: "7d", withinMs: 7 * 86400_000 },
  { key: "1d", withinMs: 86400_000 },
] as const;
export const ENTERPRISE_EXPIRED_WINDOW = "expired";

/** A janela de aviso em que o contrato está (a mais curta), ou `expired` já na tolerância. */
export function enterpriseNoticeWindow(periodEnd: Date, now: Date): string | null {
  const left = periodEnd.getTime() - now.getTime();
  if (left <= 0) return left > -PAST_DUE_GRACE_MS ? ENTERPRISE_EXPIRED_WINDOW : null;
  return [...ENTERPRISE_NOTICE_WINDOWS].reverse().find((w) => left <= w.withinMs)?.key ?? null;
}

/**
 * Põe na fila os avisos dos contratos Enterprise a terminar ou já na tolerância. Corre no worker.
 * A chave inclui a validade: renovar o contrato (outra data) volta a armar os avisos.
 */
export async function queueEnterpriseContractNotices(db: PrismaClient, now = new Date()): Promise<number> {
  const subs = await db.subscription.findMany({
    where: {
      plan: "ENTERPRISE",
      status: { in: ["ACTIVE", "PAST_DUE"] },
      organization: { status: { not: "SUSPENDED" } },
      currentPeriodEnd: {
        gt: new Date(now.getTime() - PAST_DUE_GRACE_MS),
        lte: new Date(now.getTime() + ENTERPRISE_NOTICE_WINDOWS[0].withinMs),
      },
    },
    select: { id: true, organizationId: true, currentPeriodEnd: true },
    take: 500,
  });
  let queued = 0;
  for (const sub of subs) {
    const window = enterpriseNoticeWindow(sub.currentPeriodEnd, now);
    if (!window) continue;
    const periodEnd = sub.currentPeriodEnd.toISOString();
    queued += await queueOrganizationNotice(db, {
      organizationId: sub.organizationId,
      template: "ENTERPRISE_CONTRACT_ENDING",
      subject: window === ENTERPRISE_EXPIRED_WINDOW ? "O contrato Enterprise expirou" : "O contrato Enterprise está a terminar",
      key: `enterprise-ending:${sub.id}:${periodEnd}:${window}`,
      params: { subscriptionId: sub.id, periodEnd, window },
      roles: MONEY_PEOPLE,
    });
  }
  return queued;
}

/* ------------------------------------------------------------------- Conteúdo */

const zoneOf = (country: string) => (country === "AO" ? "Africa/Luanda" : "Europe/Lisbon");
const day = (d: Date, tz: string) => formatInZone(d, tz, { dateStyle: "long", timeStyle: undefined });
const amount = (minor: bigint, currency: string) => formatMoney(money(minor, currency as CurrencyCode));

const optionalStr = (params: Prisma.JsonValue, key: string): string | null => {
  const v = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>)[key] : undefined;
  return typeof v === "string" ? v : null;
};

const ENDED_REASONS: readonly SubscriptionEndedReason[] = ["cancelled", "unpaid", "contract_expired", "contract_terminated"];

const str = (params: Prisma.JsonValue, key: string): string => {
  const v = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>)[key] : undefined;
  if (typeof v !== "string") throw new Error(`Parâmetro ${key} em falta`);
  return v;
};

export type RenderResult = { content: T.EmailContent } | { skip: string };

/** Gera o conteúdo de uma mensagem a partir do estado atual. Lança em erro temporário. */
export async function renderEmail(db: DbClient, msg: Pick<EmailMessage, "template" | "params">, deps: EmailRenderDeps): Promise<RenderResult> {
  const p = msg.params;
  const url = (path: string) => `${deps.appUrl.replace(/\/$/, "")}${path}`;
  const orderUrl = (order: { id: string; publicCode: string }) =>
    url(`/pedido/${order.publicCode}?k=${orderAccessToken(deps.linkSecret, order.id)}`);
  const userName = async (userId: string) =>
    (await db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } })).name;

  switch (msg.template) {
    case "PASSWORD_RESET": {
      const reset = await db.passwordReset.findUnique({ where: { id: str(p, "resetId") }, include: { user: { select: { name: true } } } });
      if (!reset || reset.usedAt || reset.expiresAt <= new Date()) return { skip: "O link expirou ou foi substituído antes do envio." };
      return {
        content: T.passwordResetEmail({ name: reset.user.name, url: url(`/recuperar/${passwordResetToken(deps.linkSecret, reset.id)}`) }),
      };
    }
    case "TEAM_INVITATION": {
      const inv = await db.invitation.findUnique({
        where: { id: str(p, "invitationId") },
        include: {
          organization: { select: { name: true, status: true, country: true } },
          assignedGate: { select: { name: true } },
        },
      });
      if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= new Date()) {
        return { skip: "O convite foi aceite, revogado ou expirou antes do envio." };
      }
      if (inv.organization.status === "SUSPENDED") return { skip: "A organização está suspensa." };
      const tz = zoneOf(inv.organization.country);
      const inviter = await db.user.findUnique({ where: { id: inv.invitedByUserId }, select: { name: true } });
      return {
        content: T.teamInvitationEmail({
          name: inv.name,
          organization: inv.organization.name,
          invitedBy: inviter?.name ?? null,
          role: ROLE_LABELS[inv.role],
          gate: inv.assignedGate?.name ?? null,
          expires: `${formatInZone(inv.expiresAt, tz, { dateStyle: "long", timeStyle: "short" })} (hora de ${tz === "Africa/Luanda" ? "Luanda" : "Lisboa"})`,
          url: url(`/convite/${invitationToken(deps.linkSecret, inv.id)}`),
        }),
      };
    }
    case "PASSWORD_CHANGED": {
      const user = await db.user.findUniqueOrThrow({
        where: { id: str(p, "userId") },
        select: { name: true, memberships: { select: { organization: { select: { country: true } } }, take: 1, orderBy: { createdAt: "asc" } } },
      });
      const tz = zoneOf(user.memberships[0]?.organization.country ?? "PT");
      // dateStyle não aceita timeZoneName: a zona vai por extenso.
      const when = `${formatInZone(new Date(str(p, "at")), tz, { dateStyle: "long", timeStyle: "short" })} (hora de ${tz === "Africa/Luanda" ? "Luanda" : "Lisboa"})`;
      return { content: T.passwordChangedEmail({ name: user.name, when, loginUrl: url("/entrar") }) };
    }
    case "ORDER_TICKETS": {
      const order = await db.order.findUniqueOrThrow({
        where: { id: str(p, "orderId") },
        include: { event: true, _count: { select: { tickets: true } } },
      });
      return {
        content: T.orderTicketsEmail({
          buyerName: order.buyerName,
          eventTitle: order.event.title,
          when: formatDateRange(order.event.startsAt, order.event.endsAt, order.event.timezone),
          venue: `${order.event.venueName}, ${order.event.city}`,
          orderCode: order.publicCode,
          total: amount(order.totalMinor, order.currency),
          tickets: order._count.tickets,
          url: orderUrl(order),
        }),
      };
    }
    case "REFUND_SUCCEEDED":
    case "REFUND_REJECTED": {
      const refund = await db.refund.findUniqueOrThrow({ where: { id: str(p, "refundId") }, include: { order: { include: { event: true } } } });
      const base = { buyerName: refund.order.buyerName, eventTitle: refund.order.event.title, orderCode: refund.order.publicCode, url: orderUrl(refund.order) };
      return {
        content:
          msg.template === "REFUND_SUCCEEDED"
            ? T.refundSucceededEmail({ ...base, amount: amount(refund.amountMinor, refund.currency) })
            : T.refundRejectedEmail({ ...base, reason: refund.rejectionReason ?? "Sem motivo indicado." }),
      };
    }
    case "TRIAL_ENDING": {
      const org = await db.organization.findUniqueOrThrow({ where: { id: str(p, "organizationId") } });
      if (org.status !== "TRIAL" || !org.trialEndsAt) return { skip: "A organização já subscreveu um plano." };
      if (await db.subscription.count({ where: { organizationId: org.id } })) return { skip: "A organização já subscreveu um plano." };
      const daysLeft = Math.max(1, Math.ceil((org.trialEndsAt.getTime() - Date.now()) / 86400_000));
      return {
        content: T.trialEndingEmail({
          name: await userName(str(p, "userId")),
          organization: org.name,
          endsOn: day(org.trialEndsAt, zoneOf(org.country)),
          daysLeft,
          url: url("/app/plano"),
        }),
      };
    }
    case "SUBSCRIPTION_RENEWAL_FAILED": {
      const charge = await db.subscriptionCharge.findUniqueOrThrow({ where: { id: str(p, "chargeId") }, include: { organization: true } });
      return {
        content: T.subscriptionRenewalFailedEmail({
          name: await userName(str(p, "userId")),
          organization: charge.organization.name,
          reason: charge.failureReason ?? "Pagamento recusado.",
          graceUntil: day(new Date(charge.periodStart.getTime() + PAST_DUE_GRACE_MS), zoneOf(charge.organization.country)),
          url: url("/app/plano"),
        }),
      };
    }
    case "SUBSCRIPTION_ENDED": {
      const sub = await db.subscription.findUniqueOrThrow({ where: { id: str(p, "subscriptionId") }, include: { organization: true } });
      // Emails antigos não têm o motivo: deduz-se da subscrição, como antes.
      const given = optionalStr(p, "reason");
      const reason: SubscriptionEndedReason = ENDED_REASONS.find((r) => r === given) ?? (sub.cancelAtPeriodEnd ? "cancelled" : "unpaid");
      return {
        content: T.subscriptionEndedEmail({
          name: await userName(str(p, "userId")),
          organization: sub.organization.name,
          reason,
          url: url("/app/plano"),
        }),
      };
    }
    case "ENTERPRISE_CONTRACT_ENDING": {
      const sub = await db.subscription.findUniqueOrThrow({ where: { id: str(p, "subscriptionId") }, include: { organization: true } });
      // Renovado (outra validade), terminado ou trocado por outro plano antes de o email sair.
      if (sub.plan !== "ENTERPRISE" || sub.status === "ENDED" || sub.currentPeriodEnd.toISOString() !== str(p, "periodEnd")) {
        return { skip: "O contrato foi renovado, alterado ou terminou." };
      }
      const tz = zoneOf(sub.organization.country);
      // O fim é guardado como 00:00 do dia seguinte: mostra-se o último dia de cada prazo.
      const lastDay = (d: Date) => day(new Date(d.getTime() - 60_000), tz);
      return {
        content: T.enterpriseContractEndingEmail({
          name: await userName(str(p, "userId")),
          organization: sub.organization.name,
          reference: sub.contractReference ?? "",
          expired: str(p, "window") === "expired",
          validUntil: lastDay(sub.currentPeriodEnd),
          graceUntil: lastDay(new Date(sub.currentPeriodEnd.getTime() + PAST_DUE_GRACE_MS)),
          url: url("/app/plano"),
        }),
      };
    }
    case "PAYOUT_PAID":
    case "PAYOUT_REJECTED": {
      const payout = await db.payoutRequest.findUniqueOrThrow({ where: { id: str(p, "payoutId") }, include: { organization: true } });
      const base = {
        name: await userName(str(p, "userId")),
        organization: payout.organization.name,
        amount: amount(payout.amountMinor, payout.currency),
        url: url("/app/carteira"),
      };
      return {
        content:
          msg.template === "PAYOUT_PAID"
            ? T.payoutPaidEmail({ ...base, account: payout.ibanMasked, simulated: payout.isSimulated })
            : T.payoutRejectedEmail({ ...base, reason: payout.rejectionReason ?? "Sem motivo indicado." }),
      };
    }
  }
}

/* -------------------------------------------------------------------- Envio */

export interface EmailBatchResult {
  sent: number;
  /** Falhas temporárias (voltam a ser tentadas). */
  retried: number;
  /** Mensagens que ficaram FAILED (recusa definitiva, link expirado ou tentativas esgotadas). */
  failed: number;
  /** Sem fornecedor disponível: nada foi tentado. */
  unavailable: boolean;
}

export function retryDelayMs(attempts: number): number {
  return EMAIL_RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), EMAIL_RETRY_DELAYS_MS.length) - 1];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : "Erro desconhecido").slice(0, 300);

export async function processEmailQueue(
  db: PrismaClient,
  resolveGateway: () => EmailGateway,
  deps: EmailRenderDeps,
  opts: { limit?: number; now?: Date } = {},
): Promise<EmailBatchResult> {
  const result: EmailBatchResult = { sent: 0, retried: 0, failed: 0, unavailable: false };
  let gateway: EmailGateway;
  try {
    gateway = resolveGateway();
  } catch {
    // Sem fornecedor (EMAIL_MODE=live sem adaptador): as mensagens ficam PENDING, visíveis na plataforma.
    return { ...result, unavailable: true };
  }
  const now = opts.now ?? new Date();
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE email_messages
       SET next_attempt_at = ${new Date(now.getTime() + CLAIM_LEASE_MS)}, updated_at = now()
     WHERE id IN (
       SELECT id FROM email_messages
        WHERE status = 'PENDING' AND next_attempt_at <= ${now}
        ORDER BY next_attempt_at
        LIMIT ${opts.limit ?? 50}
        FOR UPDATE SKIP LOCKED)
    RETURNING id`;

  for (const { id } of claimed) {
    const msg = await db.emailMessage.findUniqueOrThrow({ where: { id } });
    const attempts = msg.attempts + 1;
    try {
      const rendered = await renderEmail(db, msg, deps);
      if ("skip" in rendered) {
        await db.emailMessage.update({ where: { id }, data: { status: "FAILED", attempts, lastError: rendered.skip } });
        result.failed++;
        continue;
      }
      const sent = await gateway.send({ ...rendered.content, idempotencyKey: msg.id, to: msg.toEmail });
      if (sent.status === "SENT") {
        await db.emailMessage.update({
          where: { id },
          data: {
            status: "SENT",
            attempts,
            sentAt: new Date(),
            providerMessageId: sent.providerMessageId,
            subject: rendered.content.subject.slice(0, 200),
            isSimulated: gateway.simulated,
            lastError: null,
          },
        });
        result.sent++;
        logger.info("email.sent", { emailId: id, template: msg.template, provider: gateway.name, simulated: gateway.simulated });
      } else {
        await db.emailMessage.update({ where: { id }, data: { status: "FAILED", attempts, lastError: sent.reason.slice(0, 300) } });
        result.failed++;
        logger.warn("email.rejected", { emailId: id, template: msg.template });
      }
    } catch (error) {
      const exhausted = attempts >= EMAIL_MAX_ATTEMPTS;
      await db.emailMessage.update({
        where: { id },
        data: exhausted
          ? { status: "FAILED", attempts, lastError: errorText(error) }
          : { attempts, lastError: errorText(error), nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)) },
      });
      if (exhausted) result.failed++;
      else result.retried++;
      logger.warn("email.send_failed", { emailId: id, template: msg.template, attempts, exhausted, error });
    }
  }
  return result;
}

/* ------------------------------------------------------------- Plataforma */

export const EMAIL_STATUS_FILTERS = ["todos", "PENDING", "SENT", "FAILED"] as const;
export type EmailStatusFilter = (typeof EMAIL_STATUS_FILTERS)[number];

export async function listEmails(db: DbClient, filter: EmailStatusFilter = "todos") {
  return db.emailMessage.findMany({
    where: filter === "todos" ? {} : { status: filter },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      template: true,
      toEmail: true,
      subject: true,
      status: true,
      attempts: true,
      lastError: true,
      sentAt: true,
      createdAt: true,
      isSimulated: true,
      organization: { select: { name: true } },
    },
  });
}

export async function countEmailsByStatus(db: DbClient): Promise<Record<"PENDING" | "SENT" | "FAILED", number>> {
  const rows = await db.emailMessage.groupBy({ by: ["status"], _count: { _all: true } });
  const out = { PENDING: 0, SENT: 0, FAILED: 0 };
  for (const r of rows) out[r.status] = r._count._all;
  return out;
}

/** Modelos cujo conteúdo dá acesso (link de recuperação, convite, bilhetes): ver o conteúdo fica auditado. */
const SENSITIVE: EmailTemplate[] = ["PASSWORD_RESET", "TEAM_INVITATION", "ORDER_TICKETS", "REFUND_SUCCEEDED", "REFUND_REJECTED"];

/**
 * Uma mensagem para a caixa de correio da plataforma. O conteúdo só é gerado quando o envio é
 * simulado (é a "entrega"); com um fornecedor real, a plataforma vê só o estado.
 */
export async function getEmailForPlatform(
  db: PrismaClient,
  actor: PlatformActor,
  id: string,
  deps: EmailRenderDeps & { simulated: boolean },
): Promise<{ message: EmailMessage & { organization: { name: string } | null }; content: T.EmailContent | null; note: string | null }> {
  await assertPlatformAccess(db, actor);
  if (!z.uuid().safeParse(id).success) throw new AppError("NOT_FOUND", "Mensagem não encontrada.");
  const message = await db.emailMessage.findUnique({ where: { id }, include: { organization: { select: { name: true } } } });
  if (!message) throw new AppError("NOT_FOUND", "Mensagem não encontrada.");
  if (!deps.simulated || !message.isSimulated) return { message, content: null, note: "O conteúdo só é mostrado no envio simulado." };
  const rendered = await renderEmail(db, message, deps);
  if ("skip" in rendered) return { message, content: null, note: rendered.skip };
  if (SENSITIVE.includes(message.template)) {
    await recordAudit(db, {
      organizationId: message.organizationId,
      actorUserId: actor.userId,
      action: "platform.email_viewed",
      entityType: "EmailMessage",
      entityId: message.id,
      metadata: { template: message.template },
    });
  }
  return { message, content: rendered.content, note: null };
}

/** Volta a pôr na fila uma mensagem FAILED (ex.: depois de corrigir o fornecedor). */
export async function retryEmail(db: PrismaClient, actor: PlatformActor, id: string): Promise<void> {
  await assertPlatformAccess(db, actor);
  if (!z.uuid().safeParse(id).success) throw new AppError("NOT_FOUND", "Mensagem não encontrada.");
  await db.$transaction(async (tx) => {
    const updated = await tx.emailMessage.updateMany({
      where: { id, status: "FAILED" },
      data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date() },
    });
    if (updated.count !== 1) throw new AppError("CONFLICT", "Só uma mensagem falhada pode ser reenviada.");
    const msg = await tx.emailMessage.findUniqueOrThrow({ where: { id }, select: { organizationId: true, template: true } });
    await recordAudit(tx, {
      organizationId: msg.organizationId,
      actorUserId: actor.userId,
      action: "platform.email_retried",
      entityType: "EmailMessage",
      entityId: id,
      metadata: { template: msg.template },
    });
  });
}
