import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { checkPlatformAccess, type PlatformActor } from "@/modules/platform/application/admin";
import type { AccountContext } from "@/modules/identity/application/sessions";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";

/**
 * Guarda das páginas da área de plataforma. Quem não é super-admin recebe 404 (a área não
 * se anuncia). Sem 2FA ativa → configurar; sem verificação recente → confirmar identidade.
 */
export async function requirePlatform(returnTo?: string): Promise<{ account: AccountContext; actor: PlatformActor }> {
  returnTo ??= safeAdminPath((await headers()).get("x-pathname"));
  const account = await requireAccount();
  if (!account.isSuperAdmin) notFound();
  const actor = { userId: account.userId, sessionId: account.sessionId };
  const access = await checkPlatformAccess(db, actor);
  if (access === "not_admin") notFound();
  if (access === "mfa_setup_required") redirect("/conta/seguranca?motivo=admin");
  if (access === "step_up_required") redirect(`/admin/confirmar?voltar=${encodeURIComponent(returnTo)}`);
  return { account, actor };
}

/** Só aceita destinos internos da área de plataforma (evita open redirect). */
export function safeAdminPath(raw: unknown): string {
  return typeof raw === "string" && /^\/admin(\/[A-Za-z0-9/_-]*)?(\?[A-Za-z0-9=&_%-]*)?$/.test(raw) && !raw.startsWith("/admin/confirmar")
    ? raw
    : "/admin";
}
