import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { queuePasswordChangedEmail, queuePasswordResetEmail } from "@/modules/notifications/application/emails";
import { PASSWORD_RESET_TTL_MINUTES } from "@/modules/notifications/domain/templates";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { parsePasswordResetToken } from "../domain/password-reset-token";
import { hashPassword } from "../infrastructure/password";

/**
 * Recuperação de password por email (ADR-0018).
 *
 * - O pedido responde sempre da mesma forma, exista ou não a conta.
 * - Um pedido novo invalida os anteriores; o link é de uso único e expira em 60 minutos.
 * - Definir a password termina todas as sessões e desafios de login e envia um aviso.
 * - A verificação em dois passos mantém-se: o próximo login continua a pedir o código.
 */
export const PASSWORD_RESET_TTL_MS = PASSWORD_RESET_TTL_MINUTES * 60_000;

export const requestResetSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email("Email inválido")),
});

export const resetPasswordSchema = z
  .object({
    password: z.string().min(12, "A password deve ter pelo menos 12 caracteres").max(128, "Password demasiado longa"),
    confirm: z.string().max(128),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "As passwords não coincidem." });

/** Cria o pedido e põe o email na fila. Não revela se a conta existe (devolve sempre `void`). */
export async function requestPasswordReset(db: PrismaClient, raw: { email: unknown }, now = new Date()): Promise<void> {
  const { email } = parseOrThrow(requestResetSchema, raw);
  const user = await db.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return;
  await db.$transaction(async (tx) => {
    await tx.passwordReset.updateMany({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    const reset = await tx.passwordReset.create({
      data: { userId: user.id, createdAt: now, expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS) },
    });
    await queuePasswordResetEmail(tx, { id: reset.id, userId: user.id, email: user.email });
    await recordAudit(tx, { actorUserId: null, action: "auth.password_reset_requested", entityType: "User", entityId: user.id });
  });
}

const invalidLink = () => new AppError("NOT_FOUND", "Este link expirou ou já foi usado. Peça um novo.");

/** Valida o link sem o consumir (para mostrar o formulário). */
export async function checkPasswordResetToken(db: PrismaClient, secret: string, token: string, now = new Date()): Promise<{ email: string }> {
  const id = parsePasswordResetToken(secret, token);
  if (!id) throw invalidLink();
  const reset = await db.passwordReset.findUnique({ where: { id }, include: { user: { select: { email: true } } } });
  if (!reset || reset.usedAt || reset.expiresAt <= now) throw invalidLink();
  return { email: reset.user.email };
}

/** Define a nova password. Uso único mesmo com pedidos simultâneos. */
export async function resetPassword(
  db: PrismaClient,
  secret: string,
  token: string,
  raw: { password: unknown; confirm: unknown },
  now = new Date(),
): Promise<{ userId: string }> {
  const id = parsePasswordResetToken(secret, token);
  if (!id) throw invalidLink();
  const input = parseOrThrow(resetPasswordSchema, raw);
  const passwordHash = await hashPassword(input.password);
  return db.$transaction(async (tx) => {
    const consumed = await tx.passwordReset.updateMany({
      where: { id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) throw invalidLink();
    const reset = await tx.passwordReset.findUniqueOrThrow({ where: { id }, include: { user: { select: { id: true, email: true } } } });
    const user = reset.user;
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    // Os outros links pendentes deixam de servir; todas as sessões e desafios de login terminam.
    await tx.passwordReset.updateMany({ where: { userId: user.id, usedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } });
    const sessions = await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.loginChallenge.deleteMany({ where: { userId: user.id } });
    await queuePasswordChangedEmail(tx, user, now);
    await recordAudit(tx, {
      actorUserId: user.id,
      action: "auth.password_reset",
      entityType: "User",
      entityId: user.id,
      metadata: { count: sessions.count },
    });
    return { userId: user.id };
  });
}
