import type { Prisma, PrismaClient, SubscriptionChargeKind, SubscriptionChargeStatus } from "@prisma/client";
import { queueSubscriptionEndedEmail, queueSubscriptionRenewalFailedEmail } from "@/modules/notifications/application/emails";
import { z } from "zod";
import { type AuthContext, assertCan, can } from "@/modules/identity/domain/auth-context";
import { GATE_SCOPED_ROLES } from "@/modules/identity/domain/permissions";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { type CurrencyCode, money } from "@/shared/domain/money";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import { type DbClient, type Tx, isUniqueViolation } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import type { SubscriptionBillingGateway } from "../domain/billing-gateway";
import {
  CHARGE_STUCK_AFTER_MS,
  ENTITLEMENT_SUBSCRIPTION_SELECT,
  INTERVALS,
  type Entitlement,
  type Interval,
  PAST_DUE_GRACE_MS,
  PLANS,
  PLAN_CODES,
  type PlanCode,
  type PlanLimits,
  RENEWAL_RETRY_MS,
  classifyChange,
  computeEntitlement,
  listPriceMinor,
  periodEnd,
  planName,
  upgradeProrationMinor,
} from "../domain/plans";

/**
 * Subscrições SaaS (ADR-0017).
 *
 * O plano da organização decide se pode vender (checkout público) e publicar eventos, e os
 * limites de eventos em simultâneo e de equipa de portaria. Check-in, reembolsos e
 * levantamentos nunca dependem do plano: o comprador e o dinheiro já recebido estão primeiro.
 *
 * A cobrança é feita pelo provider fora da transação, com chave de idempotência; a
 * subscrição só muda quando a cobrança é confirmada. Em modo simulado nenhum dinheiro se move.
 */

export type BillingGatewayResolver = () => SubscriptionBillingGateway;

const GATE_ROLES = [...GATE_SCOPED_ROLES] as ("GATE_CHIEF" | "GATE_OPERATOR")[];

export async function lockOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
}

/* ------------------------------------------------------------ direitos e limites */

export async function loadEntitlement(client: DbClient, organizationId: string, now = new Date()): Promise<Entitlement> {
  const org = await client.organization.findUnique({
    where: { id: organizationId },
    select: { status: true, trialEndsAt: true, subscription: { select: ENTITLEMENT_SUBSCRIPTION_SELECT } },
  });
  if (!org) throw new AppError("NOT_FOUND", "Organização não encontrada.");
  return computeEntitlement({ organization: org, subscription: org.subscription }, now);
}

export interface PlanUsage {
  activeEvents: number;
  gateTeam: number;
}

export async function loadUsage(client: DbClient, organizationId: string, now: Date, excludeInvitationEmail?: string): Promise<PlanUsage> {
  const [activeEvents, members, invitations] = await Promise.all([
    client.event.count({ where: { organizationId, status: "PUBLISHED", endsAt: { gt: now } } }),
    client.membership.count({ where: { organizationId, role: { in: GATE_ROLES }, suspendedAt: null } }),
    client.invitation.count({
      where: {
        organizationId,
        role: { in: GATE_ROLES },
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
        ...(excludeInvitationEmail ? { email: { not: excludeInvitationEmail } } : {}),
      },
    }),
  ]);
  return { activeEvents, gateTeam: members + invitations };
}

/** `null` se a utilização atual cabe nos limites; senão, o motivo (para a mensagem de erro). */
export function fitsLimits(usage: PlanUsage, limits: PlanLimits): string | null {
  if (limits.maxActiveEvents !== null && usage.activeEvents > limits.maxActiveEvents) {
    return `tem ${usage.activeEvents} eventos publicados por terminar (máximo ${limits.maxActiveEvents})`;
  }
  if (limits.maxGateTeam !== null && usage.gateTeam > limits.maxGateTeam) {
    return `tem ${usage.gateTeam} pessoas na equipa de portaria, contando convites (máximo ${limits.maxGateTeam})`;
  }
  return null;
}

const NO_SALES_MESSAGE: Record<string, string> = {
  TRIAL_ENDED: "O período experimental terminou. Escolha um plano em Plano e subscrição para voltar a vender.",
  ENDED: "A subscrição terminou. Escolha um plano em Plano e subscrição para voltar a vender.",
  SUSPENDED: "A organização está suspensa pela plataforma.",
};

/** Checkout público: a organização tem de ter um plano (ou experimental) em vigor. */
export async function assertOrganizationCanSell(client: DbClient, organizationId: string, now = new Date()): Promise<void> {
  const ent = await loadEntitlement(client, organizationId, now);
  if (!ent.canSell) throw new AppError("CONFLICT", "As vendas deste evento estão temporariamente fechadas.");
}

/** Publicar um evento: plano em vigor e dentro do limite de eventos em simultâneo. Chamar com a organização bloqueada. */
export async function assertCanPublishEvent(tx: Tx, organizationId: string, now = new Date()): Promise<void> {
  const ent = await loadEntitlement(tx, organizationId, now);
  if (!ent.canSell) throw new AppError("CONFLICT", NO_SALES_MESSAGE[ent.state] ?? "Sem plano ativo.");
  const max = ent.limits.maxActiveEvents;
  if (max === null) return;
  const { activeEvents } = await loadUsage(tx, organizationId, now);
  if (activeEvents >= max) {
    throw new AppError(
      "CONFLICT",
      ent.plan === "ENTERPRISE"
        ? `O contrato Enterprise permite ${max} eventos publicados em simultâneo. Fale com a equipa VN TICKETS para o alargar ou espere que um termine.`
        : `O plano ${ent.plan ? planName(ent.plan) : "atual"} permite ${max} eventos publicados em simultâneo. Mude para o Business Pro ou espere que um termine.`,
    );
  }
}

/** Mais uma pessoa na equipa de portaria (convite, mudança de papel ou reativação). Chamar com a organização bloqueada. */
export async function assertGateTeamCapacity(
  tx: Tx,
  organizationId: string,
  opts: { now?: Date; excludeInvitationEmail?: string } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const ent = await loadEntitlement(tx, organizationId, now);
  const max = ent.limits.maxGateTeam;
  if (max === null) return;
  const { gateTeam } = await loadUsage(tx, organizationId, now, opts.excludeInvitationEmail);
  if (gateTeam >= max) {
    throw new AppError(
      "CONFLICT",
      ent.plan === "ENTERPRISE"
        ? `O contrato Enterprise permite ${max} pessoas na equipa de portaria (contando convites pendentes). Fale com a equipa VN TICKETS para o alargar.`
        : `O plano ${ent.plan ? planName(ent.plan) : "Starter"} permite ${max} pessoas na equipa de portaria (contando convites pendentes). Mude para o Business Pro para ter mais.`,
    );
  }
}

/* ------------------------------------------------------------ leitura */

const CHARGE_HISTORY = 24;

export async function getSubscriptionOverview(db: PrismaClient, ctx: AuthContext, now = new Date()) {
  if (!can(ctx, "finance.read") && !can(ctx, "subscription.manage")) {
    throw new AppError("FORBIDDEN", "Não tem permissão para executar esta ação.");
  }
  const org = await db.organization.findUniqueOrThrow({
    where: { id: ctx.organizationId },
    select: { status: true, trialEndsAt: true, createdAt: true, baseCurrency: true, country: true, subscription: true },
  });
  const sub = org.subscription;
  const [usage, charges] = await Promise.all([
    loadUsage(db, ctx.organizationId, now),
    db.subscriptionCharge.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { createdAt: "desc" },
      take: CHARGE_HISTORY,
      include: { requestedBy: { select: { name: true } } },
    }),
  ]);
  const entitlement = computeEntitlement({ organization: org, subscription: sub }, now);
  const currency = (sub?.currency ?? org.baseCurrency) as CurrencyCode;
  const pendingCharge = charges.find((c) => c.status === "PENDING") ?? null;
  // O Enterprise não renova na aplicação: o contrato é renovado pela plataforma.
  const renews = !!sub && sub.plan !== "ENTERPRISE" && sub.status !== "ENDED" && !sub.cancelAtPeriodEnd;
  const nextPlan = sub && renews ? ((sub.scheduledPlan ?? sub.plan) as PlanCode) : null;
  const nextInterval = sub && renews ? ((sub.scheduledInterval ?? sub.interval) as Interval) : null;
  return {
    entitlement,
    subscription: sub,
    currency,
    timezone: org.country === "AO" ? "Africa/Luanda" : "Europe/Lisbon",
    trialStartedAt: org.createdAt,
    usage,
    charges,
    pendingCharge,
    pendingChargeStuck: pendingCharge ? now.getTime() - pendingCharge.updatedAt.getTime() >= CHARGE_STUCK_AFTER_MS : false,
    nextRenewal:
      sub && nextPlan && nextInterval
        ? { at: sub.currentPeriodEnd, plan: nextPlan, interval: nextInterval, amountMinor: listPriceMinor(nextPlan, nextInterval, currency) }
        : null,
    canManage: can(ctx, "subscription.manage"),
  };
}

export type ChargeRow = Awaited<ReturnType<typeof getSubscriptionOverview>>["charges"][number];

/* ------------------------------------------------------------ cobrança */

const changeSchema = z.object({
  plan: z.enum(PLAN_CODES, { error: "Plano inválido." }),
  interval: z.enum(INTERVALS, { error: "Ciclo de faturação inválido." }),
  idempotencyKey: z.uuid({ error: "Pedido inválido. Recarregue a página." }),
});

export type ChargeOutcome = SubscriptionChargeStatus;

interface NewCharge {
  organizationId: string;
  kind: SubscriptionChargeKind;
  plan: PlanCode;
  interval: Interval;
  currency: CurrencyCode;
  amountMinor: bigint;
  periodStart: Date;
  periodEnd: Date;
  idempotencyKey: string;
  requestedByUserId: string | null;
  isSimulated: boolean;
}

async function createCharge(tx: Tx, data: NewCharge): Promise<string> {
  const pending = await tx.subscriptionCharge.findFirst({
    where: { organizationId: data.organizationId, status: "PENDING" },
    select: { id: true },
  });
  if (pending) throw new AppError("CONFLICT", "Há um pagamento da subscrição por confirmar. Verifique-o antes de fazer outro.");
  const charge = await tx.subscriptionCharge.create({ data, select: { id: true } });
  await recordAudit(tx, {
    organizationId: data.organizationId,
    actorUserId: data.requestedByUserId,
    action: "subscription.charge_created",
    entityType: "SubscriptionCharge",
    entityId: charge.id,
    metadata: {
      kind: data.kind,
      plan: data.plan,
      interval: data.interval,
      amountMinor: data.amountMinor.toString(),
      currency: data.currency,
      simulated: data.isSimulated,
    },
  });
  return charge.id;
}

/** Resultado de um pedido com a mesma chave de idempotência (duplo clique ou reenvio). */
async function replayed(db: DbClient, organizationId: string, idempotencyKey: string): Promise<ChargeOutcome | null> {
  const existing = await db.subscriptionCharge.findUnique({ where: { idempotencyKey }, select: { organizationId: true, status: true } });
  if (!existing) return null;
  if (existing.organizationId !== organizationId) throw new AppError("CONFLICT", "Pedido inválido. Recarregue a página.");
  return existing.status;
}

const DESCRIPTION: Record<SubscriptionChargeKind, string> = {
  INITIAL: "Subscrição",
  UPGRADE: "Mudança de plano",
  RENEWAL: "Renovação",
};

/** Pede a cobrança ao provider (fora de qualquer transação) e aplica o resultado. */
async function dispatchCharge(db: PrismaClient, resolveGateway: BillingGatewayResolver, chargeId: string): Promise<ChargeOutcome> {
  const charge = await db.subscriptionCharge.findUniqueOrThrow({ where: { id: chargeId } });
  if (charge.status !== "PENDING") return charge.status;
  let result: Awaited<ReturnType<SubscriptionBillingGateway["charge"]>>;
  try {
    result = await resolveGateway().charge({
      chargeId: charge.id,
      idempotencyKey: charge.idempotencyKey,
      organizationId: charge.organizationId,
      amount: money(charge.amountMinor, charge.currency as CurrencyCode),
      description: `VN TICKETS ${planName(charge.plan)} — ${DESCRIPTION[charge.kind]}`,
    });
  } catch (error) {
    // Sem resposta, não se sabe se cobrou: fica por confirmar e repete-se com a MESMA chave.
    logger.error("subscription.charge_dispatch_failed", { chargeId, error: error instanceof Error ? error.message : String(error) });
    await db.subscriptionCharge.update({ where: { id: chargeId }, data: { failureReason: "O provider não respondeu." } });
    return "PENDING";
  }
  if (result.status === "SUCCEEDED") {
    await db.$transaction((tx) => applyCharge(tx, chargeId, result.providerReference ?? `ref_${chargeId}`));
    return "SUCCEEDED";
  }
  await db.$transaction((tx) => failCharge(tx, chargeId, result.failureReason ?? "Pagamento recusado pelo provider."));
  return "FAILED";
}

async function lockCharge(tx: Tx, chargeId: string) {
  await tx.$queryRaw`SELECT id FROM subscription_charges WHERE id = ${chargeId}::uuid FOR UPDATE`;
  return tx.subscriptionCharge.findUniqueOrThrow({ where: { id: chargeId } });
}

/** Cobrança confirmada: aplica o plano. Idempotente (lock da organização e da cobrança). */
async function applyCharge(tx: Tx, chargeId: string, providerReference: string): Promise<void> {
  const preview = await tx.subscriptionCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { organizationId: true } });
  await lockOrganization(tx, preview.organizationId);
  const charge = await lockCharge(tx, chargeId);
  if (charge.status === "SUCCEEDED") return;
  const now = new Date();
  await tx.subscriptionCharge.update({
    where: { id: charge.id },
    data: { status: "SUCCEEDED", paidAt: now, providerReference, failureReason: null },
  });
  const plan = charge.plan as PlanCode;
  const interval = charge.interval as Interval;
  const currency = charge.currency as CurrencyCode;
  const orgId = charge.organizationId;
  const sub = await tx.subscription.findUnique({ where: { organizationId: orgId } });
  let action: string;

  if (charge.kind === "UPGRADE") {
    if (!sub || sub.status === "ENDED") throw new Error(`Subida de plano ${chargeId} sem subscrição ativa`);
    await tx.subscription.update({
      where: { id: sub.id },
      data: { plan, priceMinor: listPriceMinor(plan, sub.interval as Interval, currency), scheduledPlan: null },
    });
    action = "subscription.upgraded";
  } else {
    const data = {
      plan,
      interval,
      currency,
      priceMinor: charge.amountMinor,
      status: "ACTIVE" as const,
      currentPeriodStart: charge.periodStart,
      currentPeriodEnd: charge.periodEnd,
      cancelAtPeriodEnd: false,
      scheduledPlan: null,
      scheduledInterval: null,
      renewalFailures: 0,
      endedAt: null,
      isSimulated: charge.isSimulated,
      // A linha pode vir de um contrato Enterprise terminado (ADR-0020).
      maxActiveEvents: null,
      maxGateTeam: null,
      contractReference: null,
    };
    await tx.subscription.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...data }, update: data });
    if (charge.kind === "INITIAL") {
      await tx.organization.updateMany({ where: { id: orgId, status: "TRIAL" }, data: { status: "ACTIVE" } });
    }
    action = charge.kind === "INITIAL" ? "subscription.activated" : "subscription.renewed";
  }
  await recordAudit(tx, {
    organizationId: orgId,
    actorUserId: charge.requestedByUserId,
    action,
    entityType: "SubscriptionCharge",
    entityId: charge.id,
    metadata: { plan, interval, amountMinor: charge.amountMinor.toString(), currency, simulated: charge.isSimulated },
  });
  await enqueueOutbox(tx, { organizationId: orgId, topic: action, payload: { chargeId: charge.id, plan } });
}

async function failCharge(tx: Tx, chargeId: string, reason: string): Promise<void> {
  const preview = await tx.subscriptionCharge.findUniqueOrThrow({ where: { id: chargeId }, select: { organizationId: true } });
  await lockOrganization(tx, preview.organizationId);
  const charge = await lockCharge(tx, chargeId);
  if (charge.status !== "PENDING") return;
  await tx.subscriptionCharge.update({ where: { id: charge.id }, data: { status: "FAILED", failureReason: reason.slice(0, 500) } });
  if (charge.kind === "RENEWAL") {
    await tx.subscription.updateMany({
      where: { organizationId: charge.organizationId, status: { in: ["ACTIVE", "PAST_DUE"] } },
      data: { status: "PAST_DUE", renewalFailures: { increment: 1 } },
    });
    await enqueueOutbox(tx, { organizationId: charge.organizationId, topic: "subscription.renewal_failed", payload: { chargeId: charge.id } });
    await queueSubscriptionRenewalFailedEmail(tx, charge);
  }
  await recordAudit(tx, {
    organizationId: charge.organizationId,
    actorUserId: charge.requestedByUserId,
    action: "subscription.charge_failed",
    entityType: "SubscriptionCharge",
    entityId: charge.id,
    metadata: { kind: charge.kind, reason: reason.slice(0, 200) },
  });
}

export type SubscriptionEndReason = "cancelled" | "unpaid" | "contract_expired" | "contract_terminated";

/** Motivo do fim de um período que acabou sem renovação. */
function endReasonFor(sub: { plan: string; cancelAtPeriodEnd: boolean }): SubscriptionEndReason {
  if (sub.plan === "ENTERPRISE") return "contract_expired";
  return sub.cancelAtPeriodEnd ? "cancelled" : "unpaid";
}

/**
 * Termina uma subscrição: período acabado (cancelada, sem pagamento depois da tolerância ou
 * contrato Enterprise expirado) ou contrato Enterprise terminado pela plataforma.
 */
export async function endSubscription(
  tx: Tx,
  sub: { id: string; organizationId: string; plan: string; cancelAtPeriodEnd: boolean },
  now: Date,
  reason: SubscriptionEndReason = endReasonFor(sub),
  actorUserId: string | null = null,
): Promise<void> {
  await tx.subscription.update({ where: { id: sub.id }, data: { status: "ENDED", endedAt: now } });
  await recordAudit(tx, {
    organizationId: sub.organizationId,
    actorUserId,
    action: "subscription.ended",
    entityType: "Subscription",
    entityId: sub.id,
    metadata: { reason, plan: sub.plan },
  });
  await enqueueOutbox(tx, { organizationId: sub.organizationId, topic: "subscription.ended", payload: { subscriptionId: sub.id } });
  await queueSubscriptionEndedEmail(tx, sub, reason, now);
}

/** O período acabou e já não há renovação possível (o worker pode ainda não ter passado). */
export function isOver(sub: { status: string; currentPeriodEnd: Date; cancelAtPeriodEnd: boolean }, now: Date): boolean {
  if (sub.status === "ENDED" || now < sub.currentPeriodEnd) return false;
  return sub.cancelAtPeriodEnd || now.getTime() >= sub.currentPeriodEnd.getTime() + PAST_DUE_GRACE_MS;
}

/* ------------------------------------------------------------ organização */

/**
 * Subscreve um plano (sem subscrição ou depois de terminada). Os dias de experimental que
 * faltam não se perdem: o período pago começa no fim do experimental.
 */
export async function subscribe(
  db: PrismaClient,
  ctx: AuthContext,
  resolveGateway: BillingGatewayResolver,
  raw: { plan: unknown; interval: unknown; idempotencyKey: unknown },
  now = new Date(),
): Promise<{ status: ChargeOutcome; replay: boolean }> {
  assertCan(ctx, "subscription.manage");
  const input = parseOrThrow(changeSchema, raw);
  const gateway = resolveGateway(); // falha cedo se não houver provider neste ambiente
  const simulated = gateway.name === "mock";

  const prior = await replayed(db, ctx.organizationId, input.idempotencyKey);
  if (prior) return { status: prior, replay: true };

  let chargeId: string;
  try {
    chargeId = await db.$transaction(async (tx) => {
      await lockOrganization(tx, ctx.organizationId);
      const again = await replayed(tx, ctx.organizationId, input.idempotencyKey);
      if (again) return null;
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: ctx.organizationId },
        select: { status: true, trialEndsAt: true, baseCurrency: true, subscription: true },
      });
      if (org.status === "SUSPENDED") throw new AppError("CONFLICT", "A organização está suspensa pela plataforma.");
      if (org.subscription && isOver(org.subscription, now)) {
        await endSubscription(tx, org.subscription, now);
        org.subscription.status = "ENDED";
      }
      if (org.subscription && org.subscription.status !== "ENDED") {
        throw new AppError(
          "CONFLICT",
          org.subscription.plan === "ENTERPRISE"
            ? "A organização tem um contrato Enterprise, gerido pela equipa VN TICKETS."
            : "A organização já tem um plano. Use a mudança de plano.",
        );
      }
      const problem = fitsLimits(await loadUsage(tx, ctx.organizationId, now), PLANS[input.plan].limits);
      if (problem) throw new AppError("CONFLICT", `Não é possível escolher o ${PLANS[input.plan].name}: ${problem}.`);
      const currency = org.baseCurrency as CurrencyCode;
      const start = org.status === "TRIAL" && org.trialEndsAt && org.trialEndsAt > now ? org.trialEndsAt : now;
      return createCharge(tx, {
        organizationId: ctx.organizationId,
        kind: "INITIAL",
        plan: input.plan,
        interval: input.interval,
        currency,
        amountMinor: listPriceMinor(input.plan, input.interval, currency),
        periodStart: start,
        periodEnd: periodEnd(start, input.interval),
        idempotencyKey: input.idempotencyKey,
        requestedByUserId: ctx.userId,
        isSimulated: simulated,
      });
    }).then((id) => id ?? "");
  } catch (error) {
    if (isUniqueViolation(error)) {
      const status = await replayed(db, ctx.organizationId, input.idempotencyKey);
      if (status) return { status, replay: true };
      throw new AppError("CONFLICT", "Há um pagamento da subscrição por confirmar. Verifique-o antes de fazer outro.");
    }
    throw error;
  }
  if (!chargeId) return { status: (await replayed(db, ctx.organizationId, input.idempotencyKey))!, replay: true };
  return { status: await dispatchCharge(db, resolveGateway, chargeId), replay: false };
}

export type PlanChangeResult =
  | { kind: "unchanged" }
  | { kind: "scheduled"; effectiveAt: Date }
  | { kind: "upgraded"; status: ChargeOutcome; amountMinor: bigint; replay: boolean };

/**
 * Muda de plano ou de ciclo. Subir de plano é imediato e cobra a diferença proporcional ao
 * tempo que falta; descer de plano ou mudar de ciclo fica marcado para a renovação.
 * Escolher o plano atual anula uma mudança marcada.
 */
export async function changePlan(
  db: PrismaClient,
  ctx: AuthContext,
  resolveGateway: BillingGatewayResolver,
  raw: { plan: unknown; interval: unknown; idempotencyKey: unknown },
  now = new Date(),
): Promise<PlanChangeResult> {
  assertCan(ctx, "subscription.manage");
  const input = parseOrThrow(changeSchema, raw);
  resolveGateway(); // falha cedo se não houver provider neste ambiente
  const prior = await replayed(db, ctx.organizationId, input.idempotencyKey);
  if (prior) {
    const charge = await db.subscriptionCharge.findUniqueOrThrow({ where: { idempotencyKey: input.idempotencyKey } });
    return { kind: "upgraded", status: prior, amountMinor: charge.amountMinor, replay: true };
  }

  type Plan = { result: PlanChangeResult; chargeId?: string };
  let planned: Plan;
  try {
    planned = await db.$transaction(async (tx): Promise<Plan> => {
      await lockOrganization(tx, ctx.organizationId);
      const sub = await tx.subscription.findUnique({ where: { organizationId: ctx.organizationId } });
      if (!sub || sub.status === "ENDED") throw new AppError("CONFLICT", "Não há plano ativo. Escolha um plano para subscrever.");
      if (sub.plan === "ENTERPRISE") throw new AppError("CONFLICT", ENTERPRISE_MANAGED);
      if (sub.status === "PAST_DUE" || now >= sub.currentPeriodEnd) {
        throw new AppError("CONFLICT", "A renovação está por pagar. Regularize o pagamento antes de mudar de plano.");
      }
      if (sub.cancelAtPeriodEnd) throw new AppError("CONFLICT", "A subscrição está cancelada no fim do período. Retome-a antes de mudar de plano.");
      const current = { plan: sub.plan as PlanCode, interval: sub.interval as Interval };
      const change = classifyChange(current, input);
      const audit = (action: string, metadata: Prisma.InputJsonValue) =>
        recordAudit(tx, { organizationId: ctx.organizationId, actorUserId: ctx.userId, action, entityType: "Subscription", entityId: sub.id, metadata });

      if (change === "same") {
        if (sub.scheduledPlan || sub.scheduledInterval) {
          await tx.subscription.update({ where: { id: sub.id }, data: { scheduledPlan: null, scheduledInterval: null } });
          await audit("subscription.change_unscheduled", { plan: sub.plan, interval: sub.interval });
        }
        return { result: { kind: "unchanged" } };
      }
      if (change === "downgrade" || change === "interval") {
        const problem = fitsLimits(await loadUsage(tx, ctx.organizationId, now), PLANS[input.plan].limits);
        if (problem) throw new AppError("CONFLICT", `Não é possível mudar para o ${PLANS[input.plan].name}: ${problem}.`);
        await tx.subscription.update({
          where: { id: sub.id },
          data: {
            scheduledPlan: input.plan === current.plan ? null : input.plan,
            scheduledInterval: input.interval === current.interval ? null : input.interval,
          },
        });
        await audit("subscription.change_scheduled", { from: current, to: { plan: input.plan, interval: input.interval } });
        await enqueueOutbox(tx, { organizationId: ctx.organizationId, topic: "subscription.changed", payload: { subscriptionId: sub.id } });
        return { result: { kind: "scheduled", effectiveAt: sub.currentPeriodEnd } };
      }

      // Subida: imediata no ciclo atual; uma mudança de ciclo pedida ao mesmo tempo fica para a renovação.
      const currency = sub.currency as CurrencyCode;
      const newPrice = listPriceMinor(input.plan, current.interval, currency);
      const amountMinor = upgradeProrationMinor(sub.priceMinor, newPrice, sub.currentPeriodStart, sub.currentPeriodEnd, now);
      const scheduledInterval = input.interval === current.interval ? null : input.interval;
      if (amountMinor === 0n) {
        await tx.subscription.update({
          where: { id: sub.id },
          data: { plan: input.plan, priceMinor: newPrice, scheduledPlan: null, scheduledInterval },
        });
        await audit("subscription.upgraded", { from: current.plan, to: input.plan, amountMinor: "0" });
        return { result: { kind: "upgraded", status: "SUCCEEDED", amountMinor, replay: false } };
      }
      await tx.subscription.update({ where: { id: sub.id }, data: { scheduledInterval } });
      const start = now > sub.currentPeriodStart ? now : sub.currentPeriodStart;
      const chargeId = await createCharge(tx, {
        organizationId: ctx.organizationId,
        kind: "UPGRADE",
        plan: input.plan,
        interval: current.interval,
        currency,
        amountMinor,
        periodStart: start,
        periodEnd: sub.currentPeriodEnd,
        idempotencyKey: input.idempotencyKey,
        requestedByUserId: ctx.userId,
        isSimulated: sub.isSimulated,
      });
      return { result: { kind: "upgraded", status: "PENDING", amountMinor, replay: false }, chargeId };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("CONFLICT", "Há um pagamento da subscrição por confirmar. Verifique-o antes de fazer outro.");
    throw error;
  }
  if (!planned.chargeId || planned.result.kind !== "upgraded") return planned.result;
  const status = await dispatchCharge(db, resolveGateway, planned.chargeId);
  return { ...planned.result, status };
}

const ENTERPRISE_MANAGED = "O plano Enterprise é gerido por contrato com a equipa VN TICKETS. Fale connosco para o alterar.";

/** Cancela no fim do período (true) ou retoma uma subscrição cancelada que ainda não terminou (false). */
export async function setCancelAtPeriodEnd(db: PrismaClient, ctx: AuthContext, cancel: boolean, now = new Date()): Promise<void> {
  assertCan(ctx, "subscription.manage");
  await db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const sub = await tx.subscription.findUnique({ where: { organizationId: ctx.organizationId } });
    if (!sub || sub.status === "ENDED") throw new AppError("CONFLICT", "Não há plano ativo.");
    if (sub.plan === "ENTERPRISE") throw new AppError("CONFLICT", ENTERPRISE_MANAGED);
    if (sub.cancelAtPeriodEnd === cancel) return;
    if (!cancel && now >= sub.currentPeriodEnd) throw new AppError("CONFLICT", "O período já terminou. Escolha um plano para subscrever de novo.");
    await tx.subscription.update({
      where: { id: sub.id },
      data: cancel ? { cancelAtPeriodEnd: true, scheduledPlan: null, scheduledInterval: null } : { cancelAtPeriodEnd: false },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: cancel ? "subscription.cancelled" : "subscription.resumed",
      entityType: "Subscription",
      entityId: sub.id,
      metadata: { periodEnd: sub.currentPeriodEnd.toISOString() },
    });
    await enqueueOutbox(tx, { organizationId: ctx.organizationId, topic: "subscription.changed", payload: { subscriptionId: sub.id } });
  });
}

/** Paga já a renovação em atraso (sem esperar pela próxima tentativa automática). */
export async function payOverdueNow(db: PrismaClient, ctx: AuthContext, resolveGateway: BillingGatewayResolver, now = new Date()): Promise<ChargeOutcome> {
  assertCan(ctx, "subscription.manage");
  resolveGateway();
  const current = await db.subscription.findUnique({ where: { organizationId: ctx.organizationId }, select: { plan: true } });
  if (current?.plan === "ENTERPRISE") throw new AppError("CONFLICT", ENTERPRISE_MANAGED);
  const outcome = await renewOne(db, resolveGateway, ctx.organizationId, now, ctx.userId);
  if (outcome === null) throw new AppError("CONFLICT", "Não há nenhuma renovação por pagar.");
  if (outcome === "ENDED") throw new AppError("CONFLICT", "A subscrição terminou. Escolha um plano para subscrever de novo.");
  return outcome;
}

/** Volta a pedir ao provider uma cobrança sem resposta (mesma chave: nunca cobra duas vezes). */
export async function verifyPendingCharge(db: PrismaClient, ctx: AuthContext, resolveGateway: BillingGatewayResolver, now = new Date()): Promise<ChargeOutcome> {
  assertCan(ctx, "subscription.manage");
  resolveGateway();
  const pending = await db.subscriptionCharge.findFirst({ where: { organizationId: ctx.organizationId, status: "PENDING" } });
  if (!pending) throw new AppError("CONFLICT", "Não há nenhum pagamento por confirmar.");
  if (now.getTime() - pending.updatedAt.getTime() < CHARGE_STUCK_AFTER_MS) {
    throw new AppError("CONFLICT", "O pagamento ainda está a ser processado. Tente daqui a 2 minutos.");
  }
  return dispatchCharge(db, resolveGateway, pending.id);
}

/* ------------------------------------------------------------ renovação (worker) */

type RenewOutcome = ChargeOutcome | "ENDED" | null;

/**
 * Trata uma subscrição cujo período terminou: termina-a (cancelada ou sem pagamento depois da
 * tolerância) ou cobra a renovação, aplicando a mudança marcada. `null` = nada a fazer agora.
 */
async function renewOne(
  db: PrismaClient,
  resolveGateway: BillingGatewayResolver,
  organizationId: string,
  now: Date,
  actorUserId: string | null = null,
): Promise<RenewOutcome> {
  const step = await db.$transaction(async (tx): Promise<{ ended: true } | { chargeId: string } | null> => {
    await lockOrganization(tx, organizationId);
    const sub = await tx.subscription.findUnique({ where: { organizationId } });
    if (!sub || sub.status === "ENDED" || now < sub.currentPeriodEnd) return null;
    const pending = await tx.subscriptionCharge.findFirst({ where: { organizationId, status: "PENDING" }, select: { id: true } });
    if (pending) return null;

    if (isOver(sub, now)) {
      await endSubscription(tx, sub, now);
      return { ended: true };
    }
    // Enterprise: nunca se cobra na aplicação; durante a tolerância espera-se que a plataforma renove o contrato.
    if (sub.plan === "ENTERPRISE") return null;
    if (actorUserId === null && sub.lastRenewalAttemptAt && now.getTime() - sub.lastRenewalAttemptAt.getTime() < RENEWAL_RETRY_MS) {
      return null;
    }
    const plan = (sub.scheduledPlan ?? sub.plan) as PlanCode;
    const interval = (sub.scheduledInterval ?? sub.interval) as Interval;
    const currency = sub.currency as CurrencyCode;
    await tx.subscription.update({ where: { id: sub.id }, data: { lastRenewalAttemptAt: now } });
    const chargeId = await createCharge(tx, {
      organizationId,
      kind: "RENEWAL",
      plan,
      interval,
      currency,
      amountMinor: listPriceMinor(plan, interval, currency),
      periodStart: sub.currentPeriodEnd,
      periodEnd: periodEnd(sub.currentPeriodEnd, interval),
      // Uma chave por tentativa: uma tentativa recusada não bloqueia a seguinte.
      idempotencyKey: `renewal:${sub.id}:${sub.currentPeriodEnd.toISOString()}:${sub.renewalFailures}`,
      requestedByUserId: actorUserId,
      isSimulated: sub.isSimulated,
    });
    return { chargeId };
  });
  if (step === null) return null;
  if ("ended" in step) return "ENDED";
  return dispatchCharge(db, resolveGateway, step.chargeId);
}

/** Executado pelo worker: renovações vencidas, fins de período e cobranças sem resposta. */
export async function processDueSubscriptions(
  db: PrismaClient,
  resolveGateway: BillingGatewayResolver,
  now = new Date(),
  limit = 100,
): Promise<{ renewed: number; failed: number; ended: number; verified: number }> {
  const counts = { renewed: 0, failed: 0, ended: 0, verified: 0 };
  const stuck = await db.subscriptionCharge.findMany({
    where: { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - CHARGE_STUCK_AFTER_MS) } },
    select: { id: true },
    take: limit,
  });
  for (const c of stuck) {
    const status = await dispatchCharge(db, resolveGateway, c.id);
    if (status !== "PENDING") counts.verified++;
  }
  const due = await db.subscription.findMany({
    where: {
      status: { in: ["ACTIVE", "PAST_DUE"] },
      currentPeriodEnd: { lte: now },
      // Um contrato Enterprise expirado só interessa ao worker no fim da tolerância (para o terminar).
      OR: [{ plan: { not: "ENTERPRISE" } }, { currentPeriodEnd: { lte: new Date(now.getTime() - PAST_DUE_GRACE_MS) } }],
    },
    select: { organizationId: true },
    orderBy: { currentPeriodEnd: "asc" },
    take: limit,
  });
  for (const s of due) {
    try {
      const outcome = await renewOne(db, resolveGateway, s.organizationId, now);
      if (outcome === "SUCCEEDED") counts.renewed++;
      else if (outcome === "FAILED") counts.failed++;
      else if (outcome === "ENDED") counts.ended++;
    } catch (error) {
      logger.error("subscription.renewal_failed", { organizationId: s.organizationId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return counts;
}

/* ------------------------------------------------------------ plataforma */

/** Estado do plano de várias organizações (listas da área de plataforma). */
export async function entitlementsFor(db: DbClient, organizationIds: string[], now = new Date()): Promise<Map<string, Entitlement>> {
  const orgs = await db.organization.findMany({
    where: { id: { in: organizationIds } },
    select: { id: true, status: true, trialEndsAt: true, subscription: { select: ENTITLEMENT_SUBSCRIPTION_SELECT } },
  });
  return new Map(orgs.map((o) => [o.id, computeEntitlement({ organization: o, subscription: o.subscription }, now)]));
}
