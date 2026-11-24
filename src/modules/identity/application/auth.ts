import { z } from "zod";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { publicCode, slugify } from "@/shared/infrastructure/crypto";
import { type DbClient, isUniqueViolation } from "@/shared/infrastructure/db";
import type { PrismaClient } from "@prisma/client";
import { getDummyHash, hashPassword, verifyPassword } from "../infrastructure/password";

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
