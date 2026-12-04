import { z } from "zod";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { publicCode, randomToken, sha256Hex, slugify } from "@/shared/infrastructure/crypto";
import { type DbClient, isUniqueViolation } from "@/shared/infrastructure/db";
import type { PrismaClient } from "@prisma/client";
import { getDummyHash, hashPassword, verifyPassword } from "../infrastructure/password";
import { isMfaEnabled, type MfaDeps, verifySecondFactor } from "./mfa";

export const TRIAL_DAYS = 30;

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Indique o seu nome").max(120),
  email: z.email("Email inválido").trim().toLowerCase().max(254),
  password: z
    .string()
    .min(12, "A password deve ter pelo menos 12 caracteres")
    .max(128, "Password demasiado longa"),
  organizationName: z.string().trim().min(2, "Indique o nome da organização").max(120),
  country: z.enum(["AO", "PT"]),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.email("Email inválido").trim().toLowerCase().max(254),
  password: z.string().min(1, "Indique a password").max(128),
});

/** Cria organização (trial) + utilizador ORGANIZER numa única transação. */
export async function registerOrganizer(
  db: PrismaClient,
  input: RegisterInput,
): Promise<{ userId: string; organizationId: string }> {
  const passwordHash = await hashPassword(input.password);
  const baseSlug = slugify(input.organizationName) || "organizacao";
  try {
    return await db.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: {
          name: input.organizationName,
          slug: `${baseSlug}-${publicCode("o", 1, 4).slice(2).toLowerCase()}`,
          country: input.country,
          baseCurrency: input.country === "AO" ? "AOA" : "EUR",
          status: "TRIAL",
          trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
        },
      });
      const user = await tx.user.create({
        data: { email: input.email, name: input.name, passwordHash },
      });
      await tx.membership.create({ data: { userId: user.id, organizationId: org.id, role: "ORGANIZER" } });
      await recordAudit(tx, {
        organizationId: org.id,
        actorUserId: user.id,
        action: "organization.created",
        entityType: "Organization",
        entityId: org.id,
      });
      return { userId: user.id, organizationId: org.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Mensagem genérica: não confirmar explicitamente a existência da conta.
      throw new AppError("CONFLICT", "Não foi possível criar a conta com estes dados. Se já tem conta, inicie sessão.");
    }
    throw error;
  }
}

/** Verifica credenciais com tempo de resposta equivalente para utilizadores inexistentes. */
export async function authenticate(
  db: DbClient,
  input: { email: string; password: string },
): Promise<{ userId: string }> {
  const user = await db.user.findUnique({ where: { email: input.email } });
  const ok = user
    ? await verifyPassword(user.passwordHash, input.password)
    : (await verifyPassword(await getDummyHash(), input.password), false);
  if (!user || !ok) {
    throw new AppError("UNAUTHENTICATED", "Email ou password incorretos.");
  }
  return { userId: user.id };
}

/* ------------------------------------------------------------ Login com 2FA */

export const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LOGIN_CHALLENGE_MAX_ATTEMPTS = 5;

export type LoginStep = { mfaRequired: false } | { mfaRequired: true; challengeToken: string };

/**
 * Depois de a password (ou outro primeiro fator) ser validada: se o utilizador tem 2FA,
 * cria um desafio de uso único (5 min, 5 tentativas) em vez de abrir sessão.
 */
export async function beginLogin(
  db: DbClient,
  input: { userId: string; organizationId: string | null },
  now = Date.now(),
): Promise<LoginStep> {
  if (!(await isMfaEnabled(db, input.userId))) return { mfaRequired: false };
  const challengeToken = randomToken(32);
  await db.loginChallenge.deleteMany({ where: { OR: [{ userId: input.userId }, { expiresAt: { lt: new Date(now) } }] } });
  await db.loginChallenge.create({
    data: {
      tokenHash: sha256Hex(challengeToken),
      userId: input.userId,
      organizationId: input.organizationId,
      expiresAt: new Date(now + LOGIN_CHALLENGE_TTL_MS),
    },
  });
  return { mfaRequired: true, challengeToken };
}

/** Conclui o desafio com um código TOTP ou de recuperação. O desafio é de uso único. */
export async function completeLoginChallenge(
  db: DbClient,
  deps: MfaDeps,
  challengeToken: string,
  code: string,
): Promise<{ userId: string; organizationId: string | null; method: "totp" | "recovery" }> {
  const now = new Date((deps.now ?? Date.now)());
  const expired = () => new AppError("UNAUTHENTICATED", "A verificação expirou. Inicie sessão novamente.");
  if (!challengeToken || challengeToken.length > 128) throw expired();
  const challenge = await db.loginChallenge.findUnique({ where: { tokenHash: sha256Hex(challengeToken) } });
  if (!challenge || challenge.expiresAt <= now) throw expired();

  // Conta a tentativa antes de verificar (pedidos concorrentes não ultrapassam o limite).
  const counted = await db.loginChallenge.updateMany({
    where: { id: challenge.id, attempts: { lt: LOGIN_CHALLENGE_MAX_ATTEMPTS }, expiresAt: { gt: now } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) {
    await db.loginChallenge.deleteMany({ where: { id: challenge.id } });
    throw expired();
  }

  const method = await verifySecondFactor(db, deps, challenge.userId, code);
  if (!method) {
    if (challenge.attempts + 1 >= LOGIN_CHALLENGE_MAX_ATTEMPTS) {
      await db.loginChallenge.deleteMany({ where: { id: challenge.id } });
      throw new AppError("UNAUTHENTICATED", "Demasiadas tentativas. Inicie sessão novamente.");
    }
    await recordAudit(db, { actorUserId: challenge.userId, action: "auth.mfa_failed", entityType: "User", entityId: challenge.userId });
    throw new AppError("UNAUTHENTICATED", "Código inválido ou já utilizado.", { code: "Código inválido ou já utilizado." });
  }
  const consumed = await db.loginChallenge.deleteMany({ where: { id: challenge.id } });
  if (consumed.count !== 1) throw expired();
  return { userId: challenge.userId, organizationId: challenge.organizationId, method };
}
