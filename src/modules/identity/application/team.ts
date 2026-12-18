import { randomUUID } from "node:crypto";
import type { EmailStatus, MembershipRole, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { sha256Hex } from "@/shared/infrastructure/crypto";
import { type DbClient, isUniqueViolation } from "@/shared/infrastructure/db";
import { queueInvitationEmail } from "@/modules/notifications/application/emails";
import { assertGateTeamCapacity } from "@/modules/subscriptions/application/subscriptions";
import { type AuthContext, assertCan } from "../domain/auth-context";
import { invitationToken } from "../domain/password-reset-token";
import { GATE_SCOPED_ROLES, ORG_ROLES, type OrgRole } from "../domain/permissions";
import { hashPassword, verifyPassword } from "../infrastructure/password";

/**
 * Gestão da equipa da organização (membros, papéis, portaria atribuída, convites).
 *
 * Os convites são links de uso único: seguem por email (ADR-0018) e o organizador também os pode
 * partilhar à mão (QR ou link). Só o hash do token é guardado; o token é derivado por HMAC do id
 * do convite, para o email o poder gerar no envio sem o guardar. Todas as mutações da equipa são
 * serializadas por organização (`SELECT … FOR UPDATE` na organização) para que a regra
 * "pelo menos um organizador ativo" não possa ser violada por pedidos concorrentes.
 */

export const INVITATION_TTL_HOURS = 72;

const optionalUuid = z.preprocess((v) => (v === "" || v === null ? undefined : v), z.uuid().optional());

export const inviteSchema = z.object({
  name: z.string().trim().min(2, "Indique o nome").max(120),
  email: z.email("Email inválido").trim().toLowerCase().max(254),
  role: z.enum(ORG_ROLES, "Escolha uma função"),
  assignedGateId: optionalUuid,
});

export const updateMemberSchema = z.object({
  membershipId: z.uuid(),
  role: z.enum(ORG_ROLES, "Escolha uma função"),
  assignedGateId: optionalUuid,
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(20).max(128),
  name: z.string().trim().max(120).optional(),
  password: z.string().min(1, "Indique a password").max(128),
});

const newAccountPassword = z
  .string()
  .min(12, "A password deve ter pelo menos 12 caracteres")
  .max(128, "Password demasiado longa");

async function lockOrganization(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
}

async function assertAnotherActiveOrganizer(
  tx: Prisma.TransactionClient,
  organizationId: string,
  excludingMembershipId: string,
): Promise<void> {
  const others = await tx.membership.count({
    where: { organizationId, role: "ORGANIZER", suspendedAt: null, id: { not: excludingMembershipId } },
  });
  if (others === 0) {
    throw new AppError("CONFLICT", "A organização precisa de pelo menos um organizador ativo.");
  }
}

/** Valida que a portaria pertence à organização e devolve o id a gravar (ou null). */
async function resolveAssignedGate(
  db: DbClient,
  ctx: AuthContext,
  role: OrgRole,
  gateId: string | undefined,
): Promise<string | null> {
  if (!gateId || !GATE_SCOPED_ROLES.includes(role)) return null;
  const gate = await db.gate.findFirst({
    where: { id: gateId, organizationId: ctx.organizationId, active: true },
    select: { id: true },
  });
  if (!gate) {
    throw new AppError("VALIDATION", "Portaria inválida.", { assignedGateId: "Escolha uma portaria ativa da organização." });
  }
  return gate.id;
}

async function getMembershipInOrg(tx: Prisma.TransactionClient, ctx: AuthContext, membershipId: string) {
  const membership = await tx.membership.findFirst({
    where: { id: membershipId, organizationId: ctx.organizationId },
  });
  if (!membership) throw new AppError("NOT_FOUND", "Membro não encontrado.");
  return membership;
}

function assertNotSelf(ctx: AuthContext, userId: string, message: string): void {
  if (userId === ctx.userId) throw new AppError("FORBIDDEN", message);
}

/* ------------------------------------------------------------------ Convites */

export async function createInvitation(
  db: PrismaClient,
  ctx: AuthContext,
  raw: unknown,
  deps: { linkSecret: string },
): Promise<{ invitationId: string; token: string; expiresAt: Date }> {
  assertCan(ctx, "member.manage");
  const input = parseOrThrow(inviteSchema, raw);
  const assignedGateId = await resolveAssignedGate(db, ctx, input.role, input.assignedGateId);

  const invitationId = randomUUID();
  const token = invitationToken(deps.linkSecret, invitationId);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_HOURS * 3600_000);
  try {
    return await db.$transaction(async (tx) => {
      await lockOrganization(tx, ctx.organizationId);
      const existing = await tx.membership.findFirst({
        where: { organizationId: ctx.organizationId, user: { email: input.email } },
        select: { id: true },
      });
      if (existing) {
        throw new AppError("CONFLICT", "Este email já pertence a um membro da equipa.", {
          email: "Já é membro desta organização.",
        });
      }
      // Limite de equipa de portaria do plano (ADR-0017); o convite pendente para o mesmo email é substituído.
      if (GATE_SCOPED_ROLES.includes(input.role)) {
        await assertGateTeamCapacity(tx, ctx.organizationId, { excludeInvitationEmail: input.email });
      }
      // Um novo convite substitui o anterior pendente para o mesmo email.
      await tx.invitation.updateMany({
        where: { organizationId: ctx.organizationId, email: input.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const invitation = await tx.invitation.create({
        data: {
          id: invitationId,
          organizationId: ctx.organizationId,
          email: input.email,
          name: input.name,
          role: input.role,
          assignedGateId,
          tokenHash: sha256Hex(token),
          invitedByUserId: ctx.userId,
          expiresAt,
        },
      });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "member.invited",
        entityType: "Invitation",
        entityId: invitation.id,
        metadata: { role: input.role, assignedGateId },
      });
      await queueInvitationEmail(tx, invitation.id);
      return { invitationId: invitation.id, token, expiresAt };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("CONFLICT", "Já existe um convite pendente para este email.");
    throw error;
  }
}

/**
 * Volta a enviar o email de um convite pendente (o link é o mesmo: é derivado do id). Se já houver
 * um envio por fazer, não acrescenta outro.
 */
export async function resendInvitationEmail(
  db: PrismaClient,
  ctx: AuthContext,
  invitationId: string,
): Promise<{ queued: boolean }> {
  assertCan(ctx, "member.manage");
  if (!z.uuid().safeParse(invitationId).success) throw new AppError("NOT_FOUND", "Convite não encontrado.");
  return db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const inv = await tx.invitation.findFirst({
      where: { id: invitationId, organizationId: ctx.organizationId, acceptedAt: null, revokedAt: null },
      select: { id: true, expiresAt: true },
    });
    if (!inv) throw new AppError("NOT_FOUND", "Convite não encontrado ou já utilizado.");
    if (inv.expiresAt <= new Date()) {
      throw new AppError("CONFLICT", "Este convite expirou. Revogue-o e crie um novo.");
    }
    const waiting = await tx.emailMessage.count({
      where: {
        organizationId: ctx.organizationId,
        template: "TEAM_INVITATION",
        status: "PENDING",
        params: { path: ["invitationId"], equals: inv.id },
      },
    });
    if (waiting > 0) return { queued: false };
    await queueInvitationEmail(tx, inv.id, new Date());
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "member.invitation_resent",
      entityType: "Invitation",
      entityId: inv.id,
    });
    return { queued: true };
  });
}

export async function revokeInvitation(db: PrismaClient, ctx: AuthContext, invitationId: string): Promise<void> {
  assertCan(ctx, "member.manage");
  const { count } = await db.invitation.updateMany({
    where: { id: invitationId, organizationId: ctx.organizationId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw new AppError("NOT_FOUND", "Convite não encontrado ou já utilizado.");
  await recordAudit(db, {
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    action: "member.invitation_revoked",
    entityType: "Invitation",
    entityId: invitationId,
  });
}

export interface InvitationPreview {
  organizationName: string;
  name: string;
  email: string;
  role: MembershipRole;
  gateName: string | null;
  expiresAt: Date;
  /** Já existe conta com este email: o convidado confirma com a sua password atual. */
  hasAccount: boolean;
}

/** Leitura pública do convite (página /convite/[token]). Devolve null se inválido/expirado/usado. */
export async function getInvitationPreview(db: DbClient, token: string): Promise<InvitationPreview | null> {
  if (!token || token.length > 128) return null;
  const invitation = await db.invitation.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: { organization: { select: { name: true, status: true } }, assignedGate: { select: { name: true } } },
  });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date()) return null;
  if (invitation.organization.status === "SUSPENDED") return null;
  const user = await db.user.findUnique({ where: { email: invitation.email }, select: { id: true } });
  return {
    organizationName: invitation.organization.name,
    name: invitation.name,
    email: invitation.email,
    role: invitation.role,
    gateName: invitation.assignedGate?.name ?? null,
    expiresAt: invitation.expiresAt,
    hasAccount: !!user,
  };
}

/**
 * Aceita um convite. Conta nova: define nome e password (≥ 12). Conta existente: tem de
 * provar a posse com a password atual — o link sozinho nunca dá acesso a uma conta existente.
 * O consumo do convite é condicional (uso único mesmo com pedidos concorrentes).
 */
export async function acceptInvitation(
  db: PrismaClient,
  raw: unknown,
): Promise<{ userId: string; organizationId: string; role: MembershipRole }> {
  const input = parseOrThrow(acceptInvitationSchema, raw);
  const invalid = () => new AppError("NOT_FOUND", "Convite inválido, expirado ou já utilizado.");

  const invitation = await db.invitation.findUnique({ where: { tokenHash: sha256Hex(input.token) } });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date()) throw invalid();

  const existingUser = await db.user.findUnique({ where: { email: invitation.email } });
  let newUser: { name: string; passwordHash: string } | null = null;
  if (existingUser) {
    if (!(await verifyPassword(existingUser.passwordHash, input.password))) {
      throw new AppError("UNAUTHENTICATED", "Password incorreta para a conta existente.", {
        password: "Use a password atual da sua conta.",
      });
    }
  } else {
    const name = (input.name ?? "").trim();
    if (name.length < 2) throw new AppError("VALIDATION", "Indique o seu nome.", { name: "Indique o seu nome" });
    const pw = newAccountPassword.safeParse(input.password);
    if (!pw.success) {
      throw new AppError("VALIDATION", "Password inválida.", { password: pw.error.issues[0]?.message ?? "Password inválida" });
    }
    newUser = { name, passwordHash: await hashPassword(input.password) };
  }

  try {
    return await db.$transaction(async (tx) => {
      await lockOrganization(tx, invitation.organizationId);
      const consumed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (consumed.count !== 1) throw invalid();

      const userId = existingUser
        ? existingUser.id
        : (await tx.user.create({ data: { email: invitation.email, name: newUser!.name, passwordHash: newUser!.passwordHash } })).id;

      // A portaria pode ter sido desativada entretanto: nesse caso o membro fica sem portaria fixa.
      const gate = invitation.assignedGateId
        ? await tx.gate.findFirst({ where: { id: invitation.assignedGateId, active: true }, select: { id: true } })
        : null;
      await tx.membership.create({
        data: { userId, organizationId: invitation.organizationId, role: invitation.role, assignedGateId: gate?.id ?? null },
      });
      await recordAudit(tx, {
        organizationId: invitation.organizationId,
        actorUserId: userId,
        action: "member.joined",
        entityType: "Invitation",
        entityId: invitation.id,
        metadata: { role: invitation.role, newAccount: !existingUser },
      });
      return { userId, organizationId: invitation.organizationId, role: invitation.role };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("CONFLICT", "Esta conta já é membro desta organização.");
    throw error;
  }
}

/* ------------------------------------------------------------------ Membros */

export async function updateMember(db: PrismaClient, ctx: AuthContext, raw: unknown): Promise<void> {
  assertCan(ctx, "member.manage");
  const input = parseOrThrow(updateMemberSchema, raw);
  const assignedGateId = await resolveAssignedGate(db, ctx, input.role, input.assignedGateId);
  await db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const membership = await getMembershipInOrg(tx, ctx, input.membershipId);
    if (membership.role !== input.role) assertNotSelf(ctx, membership.userId, "Não pode alterar a sua própria função.");
    if (membership.role === "ORGANIZER" && input.role !== "ORGANIZER") {
      await assertAnotherActiveOrganizer(tx, ctx.organizationId, membership.id);
    }
    if (GATE_SCOPED_ROLES.includes(input.role) && !GATE_SCOPED_ROLES.includes(membership.role) && !membership.suspendedAt) {
      await assertGateTeamCapacity(tx, ctx.organizationId);
    }
    await tx.membership.update({ where: { id: membership.id }, data: { role: input.role, assignedGateId } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "member.updated",
      entityType: "Membership",
      entityId: membership.id,
      metadata: { fromRole: membership.role, toRole: input.role, assignedGateId },
    });
  });
}

export async function setMemberSuspended(
  db: PrismaClient,
  ctx: AuthContext,
  membershipId: string,
  suspended: boolean,
): Promise<void> {
  assertCan(ctx, "member.manage");
  await db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const membership = await getMembershipInOrg(tx, ctx, membershipId);
    assertNotSelf(ctx, membership.userId, "Não pode suspender a sua própria conta.");
    if (suspended && membership.role === "ORGANIZER") {
      await assertAnotherActiveOrganizer(tx, ctx.organizationId, membership.id);
    }
    if (!suspended && membership.suspendedAt && GATE_SCOPED_ROLES.includes(membership.role)) {
      await assertGateTeamCapacity(tx, ctx.organizationId);
    }
    await tx.membership.update({ where: { id: membership.id }, data: { suspendedAt: suspended ? new Date() : null } });
    if (suspended) {
      await tx.session.deleteMany({ where: { userId: membership.userId, activeOrganizationId: ctx.organizationId } });
    }
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: suspended ? "member.suspended" : "member.reactivated",
      entityType: "Membership",
      entityId: membership.id,
    });
  });
}

export async function removeMember(db: PrismaClient, ctx: AuthContext, membershipId: string): Promise<void> {
  assertCan(ctx, "member.manage");
  await db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const membership = await getMembershipInOrg(tx, ctx, membershipId);
    assertNotSelf(ctx, membership.userId, "Não pode remover a sua própria conta.");
    if (membership.role === "ORGANIZER") await assertAnotherActiveOrganizer(tx, ctx.organizationId, membership.id);
    await tx.membership.delete({ where: { id: membership.id } });
    await tx.session.deleteMany({ where: { userId: membership.userId, activeOrganizationId: ctx.organizationId } });
    // O histórico (checkin_logs, audit_logs) mantém-se: referencia o utilizador, não a membership.
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "member.removed",
      entityType: "Membership",
      entityId: membership.id,
      metadata: { role: membership.role },
    });
  });
}

/** "Desconectar sessões remotas": termina as sessões do membro nesta organização (exceto a atual). */
export async function revokeMemberSessions(db: PrismaClient, ctx: AuthContext, membershipId: string): Promise<number> {
  assertCan(ctx, "member.manage");
  const membership = await getMembershipInOrg(db, ctx, membershipId);
  const { count } = await db.session.deleteMany({
    where: { userId: membership.userId, activeOrganizationId: ctx.organizationId, id: { not: ctx.sessionId } },
  });
  await recordAudit(db, {
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    action: "member.sessions_revoked",
    entityType: "Membership",
    entityId: membership.id,
    metadata: { count },
  });
  return count;
}

/* ------------------------------------------------------------------ Leitura */

export interface TeamMemberRow {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  gate: { id: string; name: string; eventTitle: string } | null;
  suspended: boolean;
  isSelf: boolean;
  activeSessions: number;
  lastSeenAt: Date | null;
  scans24h: number;
  accepted24h: number;
}

export interface PendingInvitationRow {
  id: string;
  name: string;
  email: string;
  role: MembershipRole;
  gateName: string | null;
  expiresAt: Date;
  expired: boolean;
  /** Último email do convite (null: criado antes dos convites por email). */
  delivery: { status: EmailStatus; at: Date } | null;
}

export async function listTeam(
  db: PrismaClient,
  ctx: AuthContext,
): Promise<{ members: TeamMemberRow[]; invitations: PendingInvitationRow[] }> {
  assertCan(ctx, "member.manage");
  const now = new Date();
  const since = new Date(now.getTime() - 24 * 3600_000);

  const [memberships, invitations] = await Promise.all([
    db.membership.findMany({
      where: { organizationId: ctx.organizationId },
      include: {
        user: { select: { id: true, name: true, email: true } },
        assignedGate: { select: { id: true, name: true, event: { select: { title: true } } } },
      },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      take: 500,
    }),
    db.invitation.findMany({
      where: { organizationId: ctx.organizationId, acceptedAt: null, revokedAt: null },
      include: { assignedGate: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);

  const inviteEmails = invitations.length
    ? await db.emailMessage.findMany({
        where: {
          organizationId: ctx.organizationId,
          template: "TEAM_INVITATION",
          createdAt: { gte: invitations[invitations.length - 1].createdAt },
        },
        select: { params: true, status: true, sentAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
        take: 500,
      })
    : [];
  const emailBy = new Map<string, { status: EmailStatus; at: Date }>();
  for (const m of inviteEmails) {
    const id = (m.params as { invitationId?: unknown } | null)?.invitationId;
    if (typeof id === "string") emailBy.set(id, { status: m.status, at: m.sentAt ?? m.createdAt });
  }

  const userIds = memberships.map((m) => m.userId);
  const [sessions, scans] = await Promise.all([
    db.session.groupBy({
      by: ["userId"],
      where: { userId: { in: userIds }, activeOrganizationId: ctx.organizationId, expiresAt: { gt: now } },
      _count: { _all: true },
      _max: { lastSeenAt: true },
    }),
    db.checkinLog.groupBy({
      by: ["operatorUserId", "result"],
      where: { organizationId: ctx.organizationId, operatorUserId: { in: userIds }, createdAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);
  const sessionsBy = new Map(sessions.map((s) => [s.userId, s]));

  return {
    members: memberships.map((m) => {
      const s = sessionsBy.get(m.userId);
      const userScans = scans.filter((x) => x.operatorUserId === m.userId);
      return {
        membershipId: m.id,
        userId: m.userId,
        name: m.user.name,
        email: m.user.email,
        role: m.role,
        gate: m.assignedGate ? { id: m.assignedGate.id, name: m.assignedGate.name, eventTitle: m.assignedGate.event.title } : null,
        suspended: m.suspendedAt !== null,
        isSelf: m.userId === ctx.userId,
        activeSessions: s?._count._all ?? 0,
        lastSeenAt: s?._max.lastSeenAt ?? null,
        scans24h: userScans.reduce((acc, x) => acc + x._count._all, 0),
        accepted24h: userScans.filter((x) => x.result === "ACCEPTED").reduce((acc, x) => acc + x._count._all, 0),
      };
    }),
    invitations: invitations.map((i) => ({
      id: i.id,
      name: i.name,
      email: i.email,
      role: i.role,
      gateName: i.assignedGate?.name ?? null,
      expiresAt: i.expiresAt,
      expired: i.expiresAt <= now,
      delivery: emailBy.get(i.id) ?? null,
    })),
  };
}

export interface GateOverview {
  id: string;
  name: string;
  active: boolean;
  eventId: string;
  eventTitle: string;
  operators: string[];
  scans24h: number;
  accepted24h: number;
}

/** Resumo das portarias dos eventos publicados (cartões no topo da página da equipa). */
export async function listGateOverview(db: PrismaClient, ctx: AuthContext): Promise<GateOverview[]> {
  assertCan(ctx, "member.manage");
  const since = new Date(Date.now() - 24 * 3600_000);
  const gates = await db.gate.findMany({
    where: { organizationId: ctx.organizationId, event: { status: "PUBLISHED" } },
    include: {
      event: { select: { id: true, title: true } },
      members: { where: { suspendedAt: null }, select: { user: { select: { name: true } } } },
    },
    orderBy: [{ event: { startsAt: "asc" } }, { createdAt: "asc" }],
    take: 30,
  });
  const scans = await db.checkinLog.groupBy({
    by: ["gateId", "result"],
    where: { organizationId: ctx.organizationId, gateId: { in: gates.map((g) => g.id) }, createdAt: { gte: since } },
    _count: { _all: true },
  });
  return gates.map((g) => {
    const rows = scans.filter((s) => s.gateId === g.id);
    return {
      id: g.id,
      name: g.name,
      active: g.active,
      eventId: g.event.id,
      eventTitle: g.event.title,
      operators: g.members.map((m) => m.user.name),
      scans24h: rows.reduce((a, r) => a + r._count._all, 0),
      accepted24h: rows.filter((r) => r.result === "ACCEPTED").reduce((a, r) => a + r._count._all, 0),
    };
  });
}

/** Portarias ativas para os seletores (convite e edição). */
export async function listAssignableGates(db: DbClient, ctx: AuthContext) {
  return db.gate.findMany({
    where: { organizationId: ctx.organizationId, active: true, event: { status: { in: ["DRAFT", "PUBLISHED"] } } },
    select: { id: true, name: true, event: { select: { title: true } } },
    orderBy: [{ event: { startsAt: "asc" } }, { createdAt: "asc" }],
    take: 100,
  });
}
