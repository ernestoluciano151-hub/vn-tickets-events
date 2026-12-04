import type { DbClient } from "@/shared/infrastructure/db";
import { randomToken, sha256Hex } from "@/shared/infrastructure/crypto";
import type { AuthContext } from "../domain/auth-context";

/** Expiração por inatividade (sliding) e expiração absoluta. */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export async function createSession(
  db: DbClient,
  input: { userId: string; organizationId: string | null; userAgent: string | null; mfaVerified?: boolean },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_IDLE_MS);
  await db.session.create({
    data: {
      tokenHash: sha256Hex(token),
      userId: input.userId,
      activeOrganizationId: input.organizationId,
      expiresAt,
      userAgent: input.userAgent?.slice(0, 255) ?? null,
      mfaVerifiedAt: input.mfaVerified ? new Date(now) : null,
    },
  });
  return { token, expiresAt };
}

async function loadValidSession(db: DbClient, token: string) {
  if (!token || token.length > 128) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: {
      user: {
        include: {
          memberships: { include: { organization: true }, orderBy: { createdAt: "asc" } },
          mfa: { select: { enabledAt: true } },
        },
      },
    },
  });
  if (!session) return null;
  const now = Date.now();
  const absoluteExpiry = session.createdAt.getTime() + SESSION_ABSOLUTE_MS;
  if (session.expiresAt.getTime() <= now || absoluteExpiry <= now) {
    await db.session.deleteMany({ where: { id: session.id } });
    return null;
  }
  // Organizações suspensas e memberships suspensas não dão acesso.
  const memberships = session.user.memberships.filter(
    (m) => m.organization.status !== "SUSPENDED" && m.suspendedAt === null,
  );
  return { session, memberships, now, absoluteExpiry };
}

/**
 * Resolve o token do cookie num AuthContext. Valida expiração (idle + absoluta) e que a
 * organização ativa continua a ter uma membership válida para o utilizador.
 */
export async function resolveSession(db: DbClient, token: string): Promise<AuthContext | null> {
  const loaded = await loadValidSession(db, token);
  if (!loaded) return null;
  const { session, memberships, now, absoluteExpiry } = loaded;
  const membership =
    memberships.find((m) => m.organizationId === session.activeOrganizationId) ?? memberships[0] ?? null;
  if (!membership) return null;

  if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS || membership.organizationId !== session.activeOrganizationId) {
    await db.session.update({
      where: { id: session.id },
      data: {
        lastSeenAt: new Date(now),
        expiresAt: new Date(Math.min(now + SESSION_IDLE_MS, absoluteExpiry)),
        activeOrganizationId: membership.organizationId,
      },
    });
  }

  return {
    userId: session.user.id,
    userName: session.user.name,
    userEmail: session.user.email,
    organizationId: membership.organizationId,
    organizationName: membership.organization.name,
    role: membership.role,
    assignedGateId: membership.assignedGateId,
    sessionId: session.id,
  };
}

/** Contexto da conta (independente de organização): página de segurança e área de plataforma. */
export interface AccountContext {
  readonly userId: string;
  readonly userName: string;
  readonly userEmail: string;
  readonly isSuperAdmin: boolean;
  readonly mfaEnabled: boolean;
  /** Última verificação do segundo fator nesta sessão. */
  readonly mfaVerifiedAt: Date | null;
  readonly hasOrganization: boolean;
  readonly sessionId: string;
}

export async function resolveAccount(db: DbClient, token: string): Promise<AccountContext | null> {
  const loaded = await loadValidSession(db, token);
  if (!loaded) return null;
  const { session, memberships, now, absoluteExpiry } = loaded;
  if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.session.update({
      where: { id: session.id },
      data: { lastSeenAt: new Date(now), expiresAt: new Date(Math.min(now + SESSION_IDLE_MS, absoluteExpiry)) },
    });
  }
  return {
    userId: session.user.id,
    userName: session.user.name,
    userEmail: session.user.email,
    isSuperAdmin: session.user.isSuperAdmin,
    mfaEnabled: !!session.user.mfa?.enabledAt,
    mfaVerifiedAt: session.mfaVerifiedAt,
    hasOrganization: memberships.length > 0,
    sessionId: session.id,
  };
}

/** Página inicial após login: backoffice, área de plataforma ou segurança da conta. */
export function homePathFor(account: Pick<AccountContext, "hasOrganization" | "isSuperAdmin">): string {
  if (account.hasOrganization) return "/app";
  if (account.isSuperAdmin) return "/admin";
  return "/conta/seguranca";
}

/** Lista as sessões ativas do utilizador (sem tokens). */
export async function listUserSessions(db: DbClient, userId: string) {
  return db.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, lastSeenAt: true, userAgent: true, mfaVerifiedAt: true },
    orderBy: { lastSeenAt: "desc" },
    take: 50,
  });
}

/** Termina todas as sessões do utilizador exceto a atual. */
export async function revokeOtherSessions(db: DbClient, userId: string, currentSessionId: string): Promise<number> {
  const { count } = await db.session.deleteMany({ where: { userId, id: { not: currentSessionId } } });
  return count;
}

/** Marca a sessão atual como verificada com segundo fator agora (step-up). */
export async function markSessionMfaVerified(db: DbClient, sessionId: string, userId: string): Promise<void> {
  await db.session.updateMany({ where: { id: sessionId, userId }, data: { mfaVerifiedAt: new Date() } });
}

export async function revokeSession(db: DbClient, token: string): Promise<void> {
  await db.session.deleteMany({ where: { tokenHash: sha256Hex(token) } });
}

export async function purgeExpiredSessions(db: DbClient): Promise<number> {
  const { count } = await db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return count;
}
