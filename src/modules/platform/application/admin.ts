import type { OrganizationStatus, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import type { DbClient } from "@/shared/infrastructure/db";

/**
 * Área de plataforma (super-admin) — ADR-0011.
 *
 * Controlos reforçados: flag `is_super_admin` separada dos papéis de organização, 2FA
 * obrigatória, e verificação recente do segundo fator nesta sessão (step-up, 60 min).
 * Todas as condições são relidas da BD em CADA operação, não apenas na página.
 *
 * Sem acesso a dados pessoais dos tenants: a plataforma vê organizações, contagens e
 * auditoria; não vê participantes, pedidos individuais nem bilhetes.
 */

export const ADMIN_STEP_UP_MS = 60 * 60 * 1000;

export interface PlatformActor {
  userId: string;
  sessionId: string;
}

export type PlatformAccess = "ok" | "not_admin" | "mfa_setup_required" | "step_up_required";

/** Avalia o acesso à área de plataforma a partir do estado atual na BD. */
export async function checkPlatformAccess(db: DbClient, actor: PlatformActor, now = Date.now()): Promise<PlatformAccess> {
  const [user, session] = await Promise.all([
    db.user.findUnique({ where: { id: actor.userId }, select: { isSuperAdmin: true, mfa: { select: { enabledAt: true } } } }),
    db.session.findFirst({
      where: { id: actor.sessionId, userId: actor.userId, expiresAt: { gt: new Date(now) } },
      select: { mfaVerifiedAt: true },
    }),
  ]);
  if (!user?.isSuperAdmin || !session) return "not_admin";
  if (!user.mfa?.enabledAt) return "mfa_setup_required";
  if (!session.mfaVerifiedAt || now - session.mfaVerifiedAt.getTime() > ADMIN_STEP_UP_MS) return "step_up_required";
  return "ok";
}

export async function assertPlatformAccess(db: DbClient, actor: PlatformActor): Promise<void> {
  const access = await checkPlatformAccess(db, actor);
  if (access === "not_admin") throw new AppError("FORBIDDEN", "Sem acesso à área de plataforma.");
  if (access !== "ok") throw new AppError("FORBIDDEN", "Confirme a sua identidade com o código de verificação.");
}

/* ------------------------------------------------------------ Leitura */

export async function platformOverview(db: DbClient) {
  const since = new Date(Date.now() - 30 * 86400_000);
  const [byStatus, users, usersWithMfa, superAdmins, eventsPublished, paidOrders30d, newOrgs30d] = await Promise.all([
    db.organization.groupBy({ by: ["status"], _count: { _all: true } }),
    db.user.count(),
    db.userMfa.count({ where: { enabledAt: { not: null } } }),
    db.user.count({ where: { isSuperAdmin: true } }),
    db.event.count({ where: { status: "PUBLISHED" } }),
    db.order.count({ where: { status: "PAID", paidAt: { gte: since } } }),
    db.organization.count({ where: { createdAt: { gte: since } } }),
  ]);
  const count = (s: OrganizationStatus) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
  return {
    organizations: { trial: count("TRIAL"), active: count("ACTIVE"), suspended: count("SUSPENDED") },
    users,
    usersWithMfa,
    superAdmins,
    eventsPublished,
    paidOrders30d,
    newOrgs30d,
  };
}

export const ORG_STATUS_FILTERS = ["TRIAL", "ACTIVE", "SUSPENDED"] as const;

export async function listOrganizations(db: DbClient, filter: { q?: string; status?: string }) {
  const where: Prisma.OrganizationWhereInput = {};
  const q = filter.q?.trim().slice(0, 100);
  if (q) where.OR = [{ name: { contains: q, mode: "insensitive" } }, { slug: { contains: q, mode: "insensitive" } }];
  if (filter.status && (ORG_STATUS_FILTERS as readonly string[]).includes(filter.status)) {
    where.status = filter.status as OrganizationStatus;
  }
  return db.organization.findMany({
    where,
    select: {
      id: true,
      name: true,
      slug: true,
      country: true,
      status: true,
      trialEndsAt: true,
      createdAt: true,
      _count: { select: { memberships: true, events: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function getOrganizationSummary(db: DbClient, organizationId: string) {
  if (!z.uuid().safeParse(organizationId).success) return null;
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: {
      id: true,
      name: true,
      slug: true,
      country: true,
      baseCurrency: true,
      status: true,
      trialEndsAt: true,
      createdAt: true,
      subscription: {
        select: {
          plan: true,
          interval: true,
          status: true,
          priceMinor: true,
          currency: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          cancelAtPeriodEnd: true,
          isSimulated: true,
          maxActiveEvents: true,
          maxGateTeam: true,
          contractReference: true,
        },
      },
      _count: { select: { memberships: true, events: true, orders: true } },
    },
  });
  if (!org) return null;
  // Contactos dos organizadores (para suporte). Nenhum dado de participantes ou pagamentos.
  const organizers = await db.membership.findMany({
    where: { organizationId, role: "ORGANIZER" },
    select: { suspendedAt: true, user: { select: { name: true, email: true, mfa: { select: { enabledAt: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const history = await db.auditLog.findMany({
    where: { organizationId, action: { startsWith: "platform." } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return { org, organizers, history: await withActorEmails(db, history) };
}

async function withActorEmails<T extends { actorUserId: string | null }>(db: DbClient, rows: T[]) {
  const ids = [...new Set(rows.map((r) => r.actorUserId).filter((v): v is string => !!v))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
  const byId = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => ({ ...r, actorEmail: r.actorUserId ? (byId.get(r.actorUserId) ?? null) : null }));
}

export const AUDIT_SCOPES = {
  platform: { label: "Plataforma", where: { action: { startsWith: "platform." } } },
  auth: { label: "Autenticação", where: { action: { startsWith: "auth." } } },
  all: { label: "Tudo", where: {} },
} as const satisfies Record<string, { label: string; where: Prisma.AuditLogWhereInput }>;

export type AuditScope = keyof typeof AUDIT_SCOPES;

export async function listAudit(db: DbClient, scope: AuditScope) {
  const rows = await db.auditLog.findMany({
    where: AUDIT_SCOPES[scope].where,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const orgIds = [...new Set(rows.map((r) => r.organizationId).filter((v): v is string => !!v))];
  const orgs = orgIds.length ? await db.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [];
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  return (await withActorEmails(db, rows)).map((r) => ({ ...r, organizationName: r.organizationId ? (orgName.get(r.organizationId) ?? null) : null }));
}

/* ------------------------------------------------------------ Ações */

const reasonField = z.string().trim().min(5, "Indique o motivo (mín. 5 caracteres)").max(500);

export const suspendSchema = z.object({ organizationId: z.uuid(), reason: reasonField });
export const reactivateSchema = z.object({ organizationId: z.uuid(), reason: reasonField });
export const extendTrialSchema = z.object({
  organizationId: z.uuid(),
  days: z.coerce.number().int("Número inteiro").min(1, "Mínimo 1 dia").max(90, "Máximo 90 dias"),
  reason: reasonField,
});

async function lockOrg(tx: Prisma.TransactionClient, organizationId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new AppError("NOT_FOUND", "Organização não encontrada.");
  const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
  return org;
}

/**
 * Suspende uma organização: os membros perdem o acesso de imediato (as sessões e os
 * terminais offline verificam o estado em cada pedido). Os dados mantêm-se intactos.
 */
export async function suspendOrganization(db: PrismaClient, actor: PlatformActor, raw: unknown): Promise<void> {
  const input = parseOrThrow(suspendSchema, raw);
  await assertPlatformAccess(db, actor);
  await db.$transaction(async (tx) => {
    const org = await lockOrg(tx, input.organizationId);
    if (org.status === "SUSPENDED") throw new AppError("CONFLICT", "A organização já está suspensa.");
    await tx.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });
    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.organization_suspended",
      entityType: "Organization",
      entityId: org.id,
      metadata: { reason: input.reason, previousStatus: org.status },
    });
  });
}

/** Reativa uma organização, repondo o estado que tinha antes da suspensão. */
export async function reactivateOrganization(db: PrismaClient, actor: PlatformActor, raw: unknown): Promise<OrganizationStatus> {
  const input = parseOrThrow(reactivateSchema, raw);
  await assertPlatformAccess(db, actor);
  return db.$transaction(async (tx) => {
    const org = await lockOrg(tx, input.organizationId);
    if (org.status !== "SUSPENDED") throw new AppError("CONFLICT", "A organização não está suspensa.");
    const lastSuspension = await tx.auditLog.findFirst({
      where: { organizationId: org.id, action: "platform.organization_suspended" },
      orderBy: { createdAt: "desc" },
      select: { metadata: true },
    });
    const previous = (lastSuspension?.metadata as { previousStatus?: unknown } | null)?.previousStatus;
    const status: OrganizationStatus = previous === "ACTIVE" ? "ACTIVE" : "TRIAL";
    await tx.organization.update({ where: { id: org.id }, data: { status } });
    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.organization_reactivated",
      entityType: "Organization",
      entityId: org.id,
      metadata: { reason: input.reason, status },
    });
    return status;
  });
}

/** Prolonga o período experimental (a contar de hoje se já tiver terminado). */
export async function extendTrial(db: PrismaClient, actor: PlatformActor, raw: unknown): Promise<Date> {
  const input = parseOrThrow(extendTrialSchema, raw);
  await assertPlatformAccess(db, actor);
  return db.$transaction(async (tx) => {
    const org = await lockOrg(tx, input.organizationId);
    if (org.status !== "TRIAL") throw new AppError("CONFLICT", "Só é possível prolongar organizações em período experimental.");
    const base = Math.max(Date.now(), org.trialEndsAt?.getTime() ?? 0);
    const trialEndsAt = new Date(base + input.days * 86400_000);
    await tx.organization.update({ where: { id: org.id }, data: { trialEndsAt } });
    await recordAudit(tx, {
      organizationId: org.id,
      actorUserId: actor.userId,
      action: "platform.trial_extended",
      entityType: "Organization",
      entityId: org.id,
      metadata: { reason: input.reason, days: input.days, previousTrialEndsAt: org.trialEndsAt?.toISOString() ?? null, trialEndsAt: trialEndsAt.toISOString() },
    });
    return trialEndsAt;
  });
}
