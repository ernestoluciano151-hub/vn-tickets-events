import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/shared/infrastructure/db";
import { type AuthContext, can } from "../domain/auth-context";
import type { Permission } from "../domain/permissions";
import { getEnv } from "@/shared/infrastructure/env";
import { LOGIN_CHALLENGE_TTL_MS } from "../application/auth";
import type { MfaDeps } from "../application/mfa";
import {
  type AccountContext,
  createSession,
  homePathFor,
  resolveAccount,
  resolveSession,
  revokeSession,
  SESSION_ABSOLUTE_MS,
} from "../application/sessions";

/**
 * Em produção usa o prefixo `__Host-` (exige Secure, Path=/ e sem Domain).
 * Cookie HttpOnly + SameSite=Lax; as Server Actions do Next validam a origem (CSRF).
 */
export function sessionCookieName(): string {
  return process.env.NODE_ENV === "production" ? "__Host-vn_session" : "vn_session";
}

export async function startSession(
  userId: string,
  organizationId: string | null,
  userAgent: string | null,
  opts: { mfaVerified?: boolean } = {},
) {
  const { token } = await createSession(db, { userId, organizationId, userAgent, mfaVerified: opts.mfaVerified });
  const jar = await cookies();
  jar.set(sessionCookieName(), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  });
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(sessionCookieName())?.value;
  if (token) await revokeSession(db, token);
  jar.delete(sessionCookieName());
}

/** Resolve a sessão uma vez por pedido. */
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  const jar = await cookies();
  const token = jar.get(sessionCookieName())?.value;
  if (!token) return null;
  return resolveSession(db, token);
});

/** Contexto da conta (sem exigir organização). */
export const getAccountContext = cache(async (): Promise<AccountContext | null> => {
  const jar = await cookies();
  const token = jar.get(sessionCookieName())?.value;
  if (!token) return null;
  return resolveAccount(db, token);
});

export async function requireAccount(): Promise<AccountContext> {
  const account = await getAccountContext();
  if (!account) redirect("/entrar");
  return account;
}

/** Para páginas/layouts do backoffice: redireciona para login se necessário. */
export async function requireAuth(permission?: Permission): Promise<AuthContext> {
  const ctx = await getAuthContext();
  if (!ctx) {
    // Sessão válida sem organização ativa (ex.: super-admin): enviar para a área própria.
    const account = await getAccountContext();
    redirect(account ? homePathFor(account) : "/entrar");
  }
  if (permission && !can(ctx, permission)) redirect("/app/sem-permissao");
  return ctx;
}

/* ------------------------------------------------------------ 2FA */

export function mfaDeps(): MfaDeps {
  return { key: getEnv().MFA_ENCRYPTION_KEY };
}

/** Cookie do passo intermédio do login (password validada, falta o código). */
export function challengeCookieName(): string {
  return process.env.NODE_ENV === "production" ? "__Host-vn_mfa" : "vn_mfa";
}

export async function setChallengeCookie(token: string): Promise<void> {
  const jar = await cookies();
  jar.set(challengeCookieName(), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(LOGIN_CHALLENGE_TTL_MS / 1000),
  });
}

export async function readChallengeCookie(): Promise<string | null> {
  return (await cookies()).get(challengeCookieName())?.value ?? null;
}

export async function clearChallengeCookie(): Promise<void> {
  (await cookies()).delete(challengeCookieName());
}
