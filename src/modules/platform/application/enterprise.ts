import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import {
  endSubscription,
  fitsLimits,
  isOver,
  loadUsage,
  lockOrganization,
} from "@/modules/subscriptions/application/subscriptions";
import { ENTERPRISE_NOTICE_WINDOWS } from "@/modules/notifications/application/emails";
import { PAST_DUE_GRACE_MS, type PlanLimits, planName } from "@/modules/subscriptions/domain/plans";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { type CurrencyCode, MoneyError, money, parseMajorToMinor, toDecimalString } from "@/shared/domain/money";
import { utcToZonedLocal, zonedLocalToUtc } from "@/shared/domain/time";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import type { DbClient, Tx } from "@/shared/infrastructure/db";
import { type PlatformActor, assertPlatformAccess } from "./admin";

/**
 * Plano Enterprise atribuído pela plataforma (ADR-0020).
 *
 * O contrato é negociado e assinado fora da aplicação; aqui fica o que o sistema controla:
 * a validade (até ao fim do dia escolhido, na hora da organização), os limites e a referência do
 * contrato. O valor acordado é informativo: nunca é cobrado na aplicação (não há cobranças nem
 * faturas Enterprise; a faturação certificada depende do VN INVOICE).
 */

/** Um contrato não pode ir além disto (evita datas absurdas por engano). */
export const MAX_CONTRACT_DAYS = 5 * 366;
const LIMIT_MAX = 100_000;

const reasonField = z.string().trim().min(5, "Indique o motivo (mín. 5 caracteres)").max(500);

const optionalLimit = z
  .string()
  .trim()
  .max(10)
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > LIMIT_MAX) {
      ctx.addIssue({ code: "custom", message: `Número inteiro entre 1 e ${LIMIT_MAX}, ou vazio para sem limite` });
      return z.NEVER;
    }
    return n;
  });

const contractSchema = z.object({
  organizationId: z.uuid(),
  contractReference: z
    .string()
    .trim()
    .min(3, "Indique a referência do contrato (mín. 3 caracteres)")
    .max(60, "Máximo 60 caracteres"),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  interval: z.enum(["MONTHLY", "ANNUAL"], { error: "Escolha a periodicidade" }),
  price: z.string().trim().min(1, "Indique o valor acordado").max(30),
  maxActiveEvents: optionalLimit,
  maxGateTeam: optionalLimit,
  reason: reasonField,
});

const endSchema = z.object({ organizationId: z.uuid(), reason: reasonField });

export function organizationTimezone(country: string): string {
  return country === "AO" ? "Africa/Luanda" : "Europe/Lisbon";
}

/** "Válido até" (inclusive) → instante em que o contrato termina: 00:00 do dia seguinte, na hora da organização. */
export function contractEnd(validUntil: string, timezone: string): Date {
  const [y, m, d] = validUntil.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new AppError("VALIDATION", "Data inválida", { validUntil: "Data inválida" });
  }
  return zonedLocalToUtc(`${next.toISOString().slice(0, 10)}T00:00`, timezone);
}

/** Inverso de `contractEnd`, para preencher o formulário. */
export function contractValidUntil(endsAt: Date, timezone: string): string {
  return utcToZonedLocal(new Date(endsAt.getTime() - 60_000), timezone).slice(0, 10);
}

interface Terms {
  endsAt: Date;
  priceMinor: bigint;
  limits: PlanLimits;
}

function resolveTerms(input: z.infer<typeof contractSchema>, org: { country: string; baseCurrency: string }, now: Date): Terms {
  const endsAt = contractEnd(input.validUntil, organizationTimezone(org.country));
  if (endsAt <= now) throw new AppError("VALIDATION", "A data tem de ser hoje ou depois.", { validUntil: "A data tem de ser hoje ou depois" });
  if (endsAt.getTime() - now.getTime() > MAX_CONTRACT_DAYS * 86400_000) {
    throw new AppError("VALIDATION", "Máximo de 5 anos.", { validUntil: "Máximo de 5 anos" });
  }
  let priceMinor: bigint;
  try {
    priceMinor = parseMajorToMinor(input.price, org.baseCurrency as CurrencyCode);
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError("VALIDATION", "Valor inválido.", { price: error.message });
    throw error;
  }
  if (priceMinor <= 0n) throw new AppError("VALIDATION", "O valor tem de ser maior do que zero.", { price: "Tem de ser maior do que zero" });
  return { endsAt, priceMinor, limits: { maxActiveEvents: input.maxActiveEvents, maxGateTeam: input.maxGateTeam } };
}

async function lockAndLoad(tx: Tx, organizationId: string) {
  await lockOrganization(tx, organizationId);
  const org = await tx.organization.findUnique({ where: { id: organizationId }, include: { subscription: true } });
  if (!org) throw new AppError("NOT_FOUND", "Organização não encontrada.");
  return org;
}

async function assertFits(tx: Tx, organizationId: string, limits: PlanLimits, now: Date) {
  const problem = fitsLimits(await loadUsage(tx, organizationId, now), limits);
  if (problem) throw new AppError("CONFLICT", `Os limites do contrato não cabem na utilização atual: a organização ${problem}.`);
}

const limitsMeta = (l: { maxActiveEvents: number | null; maxGateTeam: number | null }) => ({
  maxActiveEvents: l.maxActiveEvents,
  maxGateTeam: l.maxGateTeam,
});

/**
 * Atribui o Enterprise. Uma subscrição Starter ou Business Pro em curso é substituída já: o valor
 * do período por usar não é devolvido automaticamente (acerta-se no contrato). Uma organização em
 * período experimental passa a ativa.
 */
export async function assignEnterprise(
  db: PrismaClient,
  actor: PlatformActor,
  raw: unknown,
  now = new Date(),
): Promise<{ endsAt: Date; replacedPlan: string | null }> {
  const input = parseOrThrow(contractSchema, raw);
  await assertPlatformAccess(db, actor);
  return db.$transaction(async (tx) => {
    const org = await lockAndLoad(tx, input.organizationId);
    if (org.status === "SUSPENDED") throw new AppError("CONFLICT", "A organização está suspensa. Reative-a antes de atribuir o Enterprise.");
    const pending = await tx.subscriptionCharge.findFirst({ where: { organizationId: org.id, status: "PENDING" }, select: { id: true } });
    if (pending) throw new AppError("CONFLICT", "Há um pagamento da subscrição por confirmar. Espere pela confirmação antes de atribuir o Enterprise.");

    let sub = org.subscription;
    if (sub && isOver(sub, now)) {
      await endSubscription(tx, sub, now);
      sub = { ...sub, status: "ENDED" };
    }
    if (sub && sub.status !== "ENDED" && sub.plan === "ENTERPRISE") {
      throw new AppError("CONFLICT", "A organização já tem um contrato Enterprise. Altere o contrato em vez de atribuir outro.");
    }
    const terms = resolveTerms(input, org, now);
    await assertFits(tx, org.id, terms.limits, now);

    const replaced = sub && sub.status !== "ENDED" ? sub : null;
    const data = {
      plan: "ENTERPRISE" as const,
      interval: input.interval,
      currency: org.baseCurrency,
      priceMinor: terms.priceMinor,
      status: "ACTIVE" as const,
      currentPeriodStart: now,
      currentPeriodEnd: terms.endsAt,
      cancelAtPeriodEnd: false,
      scheduledPlan: null,
      scheduledInterval: null,
      renewalFailures: 0,
      lastRenewalAttemptAt: null,
      endedAt: null,
      isSimulated: false,
      maxActiveEvents: terms.limits.maxActiveEvents,
      maxGateTeam: terms.limits.maxGateTeam,
      contractReference: input.contractReference,
    };
    const saved = await tx.subscription.upsert({
      where: { organizationId: org.id },
      create: { organizationId: org.id, ...data },
      update: data,
      select: { id: true },
    });
    if (org.status === "TRIAL") await tx.organization.update({ where: { id: org.id }, data: { status: "ACTIVE" } });

    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.enterprise_assigned",
      entityType: "Subscription",
      entityId: saved.id,
      metadata: {
        reason: input.reason,
        contractReference: input.contractReference,
        endsAt: terms.endsAt.toISOString(),
        interval: input.interval,
        priceMinor: terms.priceMinor.toString(),
        currency: org.baseCurrency,
        ...limitsMeta(terms.limits),
        previousOrganizationStatus: org.status,
        replaced: replaced
          ? {
              plan: replaced.plan,
              interval: replaced.interval,
              priceMinor: replaced.priceMinor.toString(),
              currentPeriodStart: replaced.currentPeriodStart.toISOString(),
              currentPeriodEnd: replaced.currentPeriodEnd.toISOString(),
            }
          : null,
      },
    });
    await enqueueOutbox(tx, { organizationId: org.id, topic: "subscription.activated", payload: { subscriptionId: saved.id, plan: "ENTERPRISE" } });
    return { endsAt: terms.endsAt, replacedPlan: replaced ? planName(replaced.plan) : null };
  });
}

/** Altera um contrato Enterprise em vigor (também durante a tolerância depois de expirar, para o renovar). */
export async function updateEnterprise(db: PrismaClient, actor: PlatformActor, raw: unknown, now = new Date()): Promise<{ endsAt: Date }> {
  const input = parseOrThrow(contractSchema, raw);
  await assertPlatformAccess(db, actor);
  return db.$transaction(async (tx) => {
    const org = await lockAndLoad(tx, input.organizationId);
    const sub = org.subscription;
    if (!sub || sub.plan !== "ENTERPRISE" || sub.status === "ENDED") throw new AppError("CONFLICT", "A organização não tem um contrato Enterprise em vigor.");
    if (isOver(sub, now)) throw new AppError("CONFLICT", "O contrato já terminou. Atribua um contrato novo.");
    const terms = resolveTerms(input, org, now);
    await assertFits(tx, org.id, terms.limits, now);
    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        interval: input.interval,
        priceMinor: terms.priceMinor,
        currentPeriodEnd: terms.endsAt,
        maxActiveEvents: terms.limits.maxActiveEvents,
        maxGateTeam: terms.limits.maxGateTeam,
        contractReference: input.contractReference,
      },
    });
    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.enterprise_updated",
      entityType: "Subscription",
      entityId: sub.id,
      metadata: {
        reason: input.reason,
        before: {
          contractReference: sub.contractReference,
          endsAt: sub.currentPeriodEnd.toISOString(),
          interval: sub.interval,
          priceMinor: sub.priceMinor.toString(),
          ...limitsMeta(sub),
        },
        after: {
          contractReference: input.contractReference,
          endsAt: terms.endsAt.toISOString(),
          interval: input.interval,
          priceMinor: terms.priceMinor.toString(),
          ...limitsMeta(terms.limits),
        },
      },
    });
    await enqueueOutbox(tx, { organizationId: org.id, topic: "subscription.changed", payload: { subscriptionId: sub.id } });
    return { endsAt: terms.endsAt };
  });
}

/**
 * Termina já um contrato Enterprise (por exemplo, por incumprimento). A bilheteira pública fecha;
 * o check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam. A organização pode
 * depois subscrever um plano na aplicação.
 */
export async function endEnterprise(db: PrismaClient, actor: PlatformActor, raw: unknown, now = new Date()): Promise<void> {
  const input = parseOrThrow(endSchema, raw);
  await assertPlatformAccess(db, actor);
  await db.$transaction(async (tx) => {
    const org = await lockAndLoad(tx, input.organizationId);
    const sub = org.subscription;
    if (!sub || sub.plan !== "ENTERPRISE" || sub.status === "ENDED") throw new AppError("CONFLICT", "A organização não tem um contrato Enterprise em vigor.");
    await endSubscription(tx, sub, now, isOver(sub, now) ? "contract_expired" : "contract_terminated", actor.userId);
    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.enterprise_ended",
      entityType: "Subscription",
      entityId: sub.id,
      metadata: { reason: input.reason, contractReference: sub.contractReference, endsAt: sub.currentPeriodEnd.toISOString() },
    });
  });
}

/** Valores atuais do contrato, para preencher o formulário de alteração. */
export function contractFormValues(
  sub: { contractReference: string | null; currentPeriodEnd: Date; interval: string; priceMinor: bigint; currency: string; maxActiveEvents: number | null; maxGateTeam: number | null },
  country: string,
) {
  return {
    contractReference: sub.contractReference ?? "",
    validUntil: contractValidUntil(sub.currentPeriodEnd, organizationTimezone(country)),
    interval: sub.interval,
    price: toDecimalString(money(sub.priceMinor, sub.currency as CurrencyCode)),
    maxActiveEvents: sub.maxActiveEvents === null ? "" : String(sub.maxActiveEvents),
    maxGateTeam: sub.maxGateTeam === null ? "" : String(sub.maxGateTeam),
  };
}

/**
 * Contratos que terminam nos próximos 30 dias ou já na tolerância (ADR-0021): a lista que a
 * plataforma vê para pedir a renovação a tempo. Os mais urgentes primeiro.
 */
export async function listEnterpriseContractsEnding(db: DbClient, now = new Date()) {
  const rows = await db.subscription.findMany({
    where: {
      plan: "ENTERPRISE",
      status: { in: ["ACTIVE", "PAST_DUE"] },
      currentPeriodEnd: {
        gt: new Date(now.getTime() - PAST_DUE_GRACE_MS),
        lte: new Date(now.getTime() + ENTERPRISE_NOTICE_WINDOWS[0].withinMs),
      },
    },
    select: { currentPeriodEnd: true, contractReference: true, organization: { select: { id: true, name: true, status: true, country: true } } },
    orderBy: { currentPeriodEnd: "asc" },
    take: 50,
  });
  return rows.map((r) => ({
    organizationId: r.organization.id,
    name: r.organization.name,
    suspended: r.organization.status === "SUSPENDED",
    timezone: organizationTimezone(r.organization.country),
    contractReference: r.contractReference,
    periodEnd: r.currentPeriodEnd,
    expired: r.currentPeriodEnd.getTime() <= now.getTime(),
    graceEndsAt: new Date(r.currentPeriodEnd.getTime() + PAST_DUE_GRACE_MS),
  }));
}
