import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import type { DbClient } from "@/shared/infrastructure/db";
import { keyedHash, open, seal } from "@/shared/infrastructure/secret-box";
import {
  generateRecoveryCode,
  generateTotpSecret,
  otpauthUri,
  parseSecondFactor,
  RECOVERY_CODE_COUNT,
  verifyTotp,
} from "../domain/totp";
import { verifyPassword } from "../infrastructure/password";

/**
 * 2FA por TOTP (ADR-0011).
 * - O segredo TOTP é cifrado com AES-256-GCM (chave `MFA_ENCRYPTION_KEY`, fora da BD), ligado ao utilizador por AAD.
 * - Cada código TOTP só é aceite uma vez (`last_used_step` avança de forma atómica).
 * - 10 códigos de recuperação de uso único; só o HMAC (subchave própria) é guardado.
 * - Ativar, desativar ou regenerar códigos exige a password atual e um código válido.
 */

export interface MfaDeps {
  /** `MFA_ENCRYPTION_KEY` (32 bytes base64url). */
  key: string;
  now?: () => number;
}

export const ENROLLMENT_TTL_MS = 10 * 60 * 1000;

const codeField = z.string().trim().min(6, "Indique o código").max(32);
const confirmSchema = z.object({
  password: z.string().min(1, "Indique a password").max(128),
  code: codeField,
});

const aad = (userId: string) => `totp:${userId}`;
const recoveryHash = (deps: MfaDeps, userId: string, code: string) => keyedHash(deps.key, "mfa-recovery", `${userId}:${code}`);
const nowOf = (deps: MfaDeps) => (deps.now ?? Date.now)();

export interface MfaStatus {
  enabled: boolean;
  enabledAt: Date | null;
  recoveryRemaining: number;
}

export async function getMfaStatus(db: DbClient, userId: string): Promise<MfaStatus> {
  const [mfa, remaining] = await Promise.all([
    db.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } }),
    db.mfaRecoveryCode.count({ where: { userId, usedAt: null } }),
  ]);
  return { enabled: !!mfa?.enabledAt, enabledAt: mfa?.enabledAt ?? null, recoveryRemaining: remaining };
}

export async function isMfaEnabled(db: DbClient, userId: string): Promise<boolean> {
  const mfa = await db.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } });
  return !!mfa?.enabledAt;
}

async function assertPassword(db: DbClient, userId: string, password: string): Promise<void> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user || !(await verifyPassword(user.passwordHash, password))) {
    throw new AppError("UNAUTHENTICATED", "Password incorreta.", { password: "Password incorreta." });
  }
}

const invalidCode = () => new AppError("UNAUTHENTICATED", "Código inválido ou já utilizado.", { code: "Código inválido ou já utilizado." });

/** Inicia (ou reinicia) a configuração: gera um segredo pendente, válido 10 minutos. */
export async function startTotpEnrollment(
  db: DbClient,
  deps: MfaDeps,
  user: { id: string; email: string },
): Promise<{ secret: string; uri: string }> {
  if (await isMfaEnabled(db, user.id)) throw new AppError("CONFLICT", "A verificação em dois passos já está ativa.");
  const secret = generateTotpSecret();
  const pending = {
    pendingSecretEnc: seal(deps.key, secret, aad(user.id)),
    pendingExpiresAt: new Date(nowOf(deps) + ENROLLMENT_TTL_MS),
  };
  await db.userMfa.upsert({ where: { userId: user.id }, create: { userId: user.id, ...pending }, update: pending });
  return { secret, uri: otpauthUri(secret, user.email) };
}

function newRecoveryCodes(deps: MfaDeps, userId: string): { plain: string[]; rows: { userId: string; codeHash: string }[] } {
  const plain = new Set<string>();
  while (plain.size < RECOVERY_CODE_COUNT) plain.add(generateRecoveryCode());
  const list = [...plain];
  return { plain: list, rows: list.map((code) => ({ userId, codeHash: recoveryHash(deps, userId, code) })) };
}

/**
 * Confirma a configuração com a password e um código da app. Ativa a 2FA, gera os códigos de
 * recuperação (devolvidos UMA vez), termina as outras sessões e marca esta como verificada.
 */
export async function confirmTotpEnrollment(
  db: PrismaClient,
  deps: MfaDeps,
  actor: { userId: string; sessionId: string },
  raw: unknown,
): Promise<{ recoveryCodes: string[] }> {
  const input = parseOrThrow(confirmSchema, raw);
  await assertPassword(db, actor.userId, input.password);
  const mfa = await db.userMfa.findUnique({ where: { userId: actor.userId } });
  if (mfa?.enabledAt) throw new AppError("CONFLICT", "A verificação em dois passos já está ativa.");
  if (!mfa?.pendingSecretEnc || !mfa.pendingExpiresAt || mfa.pendingExpiresAt.getTime() <= nowOf(deps)) {
    throw new AppError("VALIDATION", "A configuração expirou. Comece de novo.");
  }
  const secret = open(deps.key, mfa.pendingSecretEnc, aad(actor.userId));
  const step = verifyTotp(secret, input.code.replace(/\s/g, ""), nowOf(deps));
  if (step === null) throw invalidCode();

  const codes = newRecoveryCodes(deps, actor.userId);
  await db.$transaction(async (tx) => {
    const enabled = await tx.userMfa.updateMany({
      where: { userId: actor.userId, enabledAt: null, pendingSecretEnc: mfa.pendingSecretEnc },
      data: {
        totpSecretEnc: seal(deps.key, secret, aad(actor.userId)),
        enabledAt: new Date(nowOf(deps)),
        lastUsedStep: step,
        pendingSecretEnc: null,
        pendingExpiresAt: null,
      },
    });
    if (enabled.count !== 1) throw new AppError("CONFLICT", "A configuração mudou entretanto. Comece de novo.");
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: actor.userId } });
    await tx.mfaRecoveryCode.createMany({ data: codes.rows });
    await tx.session.deleteMany({ where: { userId: actor.userId, id: { not: actor.sessionId } } });
    await tx.loginChallenge.deleteMany({ where: { userId: actor.userId } });
    await tx.session.updateMany({ where: { id: actor.sessionId, userId: actor.userId }, data: { mfaVerifiedAt: new Date(nowOf(deps)) } });
    await recordAudit(tx, { actorUserId: actor.userId, action: "auth.mfa_enabled", entityType: "User", entityId: actor.userId });
  });
  return { recoveryCodes: codes.plain };
}

/**
 * Verifica um segundo fator (código TOTP de 6 dígitos ou código de recuperação) e consome-o
 * de forma atómica. Devolve o método usado, ou null se inválido/reutilizado.
 */
export async function verifySecondFactor(
  db: DbClient,
  deps: MfaDeps,
  userId: string,
  rawCode: string,
): Promise<"totp" | "recovery" | null> {
  const parsed = parseSecondFactor(rawCode);
  if (parsed.kind === "invalid") return null;
  const mfa = await db.userMfa.findUnique({ where: { userId } });
  if (!mfa?.enabledAt || !mfa.totpSecretEnc) return null;

  if (parsed.kind === "totp") {
    const step = verifyTotp(open(deps.key, mfa.totpSecretEnc, aad(userId)), parsed.code, nowOf(deps));
    if (step === null) return null;
    // Avança o passo só se for posterior ao último aceite: o mesmo código não serve duas vezes.
    const advanced = await db.userMfa.updateMany({
      where: { userId, enabledAt: { not: null }, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step },
    });
    return advanced.count === 1 ? "totp" : null;
  }

  const used = await db.mfaRecoveryCode.updateMany({
    where: { userId, codeHash: recoveryHash(deps, userId, parsed.code), usedAt: null },
    data: { usedAt: new Date(nowOf(deps)) },
  });
  if (used.count !== 1) return null;
  await recordAudit(db, { actorUserId: userId, action: "auth.mfa_recovery_used", entityType: "User", entityId: userId });
  return "recovery";
}

/** Desativa a 2FA (password + código). Contas de super-admin não podem ficar sem 2FA. */
export async function disableMfa(db: PrismaClient, deps: MfaDeps, actor: { userId: string }, raw: unknown): Promise<void> {
  const input = parseOrThrow(confirmSchema, raw);
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { isSuperAdmin: true } });
  if (user?.isSuperAdmin) {
    throw new AppError("FORBIDDEN", "Contas de super-admin têm de manter a verificação em dois passos.");
  }
  await assertPassword(db, actor.userId, input.password);
  if (!(await verifySecondFactor(db, deps, actor.userId, input.code))) throw invalidCode();
  await db.$transaction(async (tx) => {
    await tx.userMfa.deleteMany({ where: { userId: actor.userId } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: actor.userId } });
    await tx.loginChallenge.deleteMany({ where: { userId: actor.userId } });
    await tx.session.updateMany({ where: { userId: actor.userId }, data: { mfaVerifiedAt: null } });
    await recordAudit(tx, { actorUserId: actor.userId, action: "auth.mfa_disabled", entityType: "User", entityId: actor.userId });
  });
}

/** Substitui todos os códigos de recuperação (os antigos deixam de funcionar). */
export async function regenerateRecoveryCodes(
  db: PrismaClient,
  deps: MfaDeps,
  actor: { userId: string },
  raw: unknown,
): Promise<{ recoveryCodes: string[] }> {
  const input = parseOrThrow(confirmSchema, raw);
  await assertPassword(db, actor.userId, input.password);
  if (!(await verifySecondFactor(db, deps, actor.userId, input.code))) throw invalidCode();
  const codes = newRecoveryCodes(deps, actor.userId);
  await db.$transaction(async (tx) => {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: actor.userId } });
    await tx.mfaRecoveryCode.createMany({ data: codes.rows });
    await recordAudit(tx, { actorUserId: actor.userId, action: "auth.mfa_recovery_regenerated", entityType: "User", entityId: actor.userId });
  });
  return { recoveryCodes: codes.plain };
}
