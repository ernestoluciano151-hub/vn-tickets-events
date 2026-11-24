import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/shared/infrastructure/db";
import { type AuthContext, can } from "../domain/auth-context";
import type { Permission } from "../domain/permissions";
import { createSession, resolveSession, revokeSession, SESSION_ABSOLUTE_MS } from "../application/sessions";

/**
 * Em produção usa o prefixo `__Host-` (exige Secure, Path=/ e sem Domain).
 * Cookie HttpOnly + SameSite=Lax; as Server Actions do Next validam a origem (CSRF).
 */
export function sessionCookieName(): string {
  return process.env.NODE_ENV === "production" ? "__Host-vn_session" : "vn_session";
}

export async function startSession(userId: string, organizationId: string | null, userAgent: string | null) {
  const { token } = await createSession(db, { userId, organizationId, userAgent });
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

/** Para páginas/layouts do backoffice: redireciona para login se necessário. */
export async function requireAuth(permission?: Permission): Promise<AuthContext> {
  const ctx = await getAuthContext();
  if (!ctx) redirect("/entrar");
  if (permission && !can(ctx, permission)) redirect("/app/sem-permissao");
  return ctx;
}
