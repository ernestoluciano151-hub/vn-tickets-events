import type { DbClient } from "@/shared/infrastructure/db";
import { randomToken, sha256Hex } from "@/shared/infrastructure/crypto";
import type { AuthContext } from "../domain/auth-context";

/** Expiração por inatividade (sliding) e expiração absoluta. */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export async function createSession(
  db: DbClient,
  input: { userId: string; organizationId: string | null; userAgent: string | null },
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
    },
  });
  return { token, expiresAt };
}

/**
 * Resolve o token do cookie num AuthContext. Valida expiração (idle + absoluta) e que a
 * organização ativa continua a ter uma membership válida para o utilizador.
 */
export async function resolveSession(db: DbClient, token: string): Promise<AuthContext | null> {
  if (!token || token.length > 128) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: { user: { include: { memberships: { include: { organization: true }, orderBy: { createdAt: "asc" } } } } },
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

export async function revokeSession(db: DbClient, token: string): Promise<void> {
  await db.session.deleteMany({ where: { tokenHash: sha256Hex(token) } });
}

export async function purgeExpiredSessions(db: DbClient): Promise<number> {
  const { count } = await db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return count;
}
