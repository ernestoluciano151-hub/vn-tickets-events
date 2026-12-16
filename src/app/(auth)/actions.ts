"use server";

import { redirect } from "next/navigation";
import {
  authenticate,
  beginLogin,
  completeLoginChallenge,
  loginSchema,
  registerOrganizer,
  registerSchema,
} from "@/modules/identity/application/auth";
import { requestPasswordReset, resetPassword } from "@/modules/identity/application/password-reset";
import { homePathFor } from "@/modules/identity/application/sessions";
import {
  clearChallengeCookie,
  endSession,
  mfaDeps,
  readChallengeCookie,
  setChallengeCookie,
  startSession,
} from "@/modules/identity/infrastructure/next-session";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { isAppError } from "@/shared/domain/errors";
import { parseOrThrow } from "@/shared/application/validation";
import { recordAudit } from "@/shared/infrastructure/audit";
import { countAuthFailure } from "@/shared/infrastructure/metrics";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";
import { sha256Hex } from "@/shared/infrastructure/crypto";
import { getEnv } from "@/shared/infrastructure/env";

/** Destino após abrir sessão: backoffice, área de plataforma ou segurança da conta. */
async function homeAfterLogin(userId: string): Promise<string> {
  const [memberships, user] = await Promise.all([
    db.membership.count({ where: { userId, suspendedAt: null, organization: { status: { not: "SUSPENDED" } } } }),
    db.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }),
  ]);
  return homePathFor({ hasOrganization: memberships > 0, isSuperAdmin: !!user?.isSuperAdmin });
}

export async function loginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  let destination: string;
  try {
    const { ip, userAgent, requestId } = await currentRequestMeta();
    const input = parseOrThrow(loginSchema, { email: form.get("email"), password: form.get("password") });
    // Proteção contra brute force: por IP e por conta.
    await enforceRateLimit(
      { key: `login:ip:${ip}`, limit: 30, windowSeconds: 15 * 60 },
      { key: `login:email:${input.email}`, limit: 8, windowSeconds: 15 * 60 },
    );
    try {
      const { userId } = await authenticate(db, input);
      const step = await beginLogin(db, { userId, organizationId: null });
      if (step.mfaRequired) {
        // Password correta, mas falta o segundo fator: ainda não há sessão.
        await setChallengeCookie(step.challengeToken);
        destination = "/entrar/verificar";
      } else {
        await startSession(userId, null, userAgent);
        await recordAudit(db, { actorUserId: userId, action: "auth.login", entityType: "User", entityId: userId, requestId, metadata: { mfa: false } });
        destination = await homeAfterLogin(userId);
      }
    } catch (error) {
      if (isAppError(error) && error.code === "UNAUTHENTICATED") {
        countAuthFailure("password");
        await recordAudit(db, { action: "auth.login_failed", entityType: "User", requestId, metadata: { reason: "invalid_credentials" } });
      }
      throw error;
    }
  } catch (error) {
    return toActionError(error, values);
  }
  redirect(destination);
}

/** Segundo passo do login: código da app autenticadora ou código de recuperação. */
export async function verifyLoginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let destination: string;
  try {
    const { ip, userAgent, requestId } = await currentRequestMeta();
    const token = await readChallengeCookie();
    if (!token) return { ok: false, message: "A verificação expirou. Inicie sessão novamente." };
    await enforceRateLimit(
      { key: `mfa:ip:${ip}`, limit: 30, windowSeconds: 15 * 60 },
      { key: `mfa:challenge:${sha256Hex(token).slice(0, 32)}`, limit: 10, windowSeconds: 15 * 60 },
    );
    const code = String(form.get("code") ?? "").slice(0, 32);
    let result: Awaited<ReturnType<typeof completeLoginChallenge>>;
    try {
      result = await completeLoginChallenge(db, mfaDeps(), token, code);
    } catch (error) {
      if (isAppError(error) && error.code === "UNAUTHENTICATED") countAuthFailure("mfa");
      // Desafio esgotado ou expirado: limpar o cookie para recomeçar pelo login.
      if (isAppError(error) && /Inicie sessão novamente/.test(error.message)) await clearChallengeCookie();
      throw error;
    }
    await clearChallengeCookie();
    await endSession();
    await startSession(result.userId, result.organizationId, userAgent, { mfaVerified: true });
    await recordAudit(db, {
      actorUserId: result.userId,
      action: "auth.login",
      entityType: "User",
      entityId: result.userId,
      requestId,
      metadata: { mfa: true, method: result.method },
    });
    destination = await homeAfterLogin(result.userId);
  } catch (error) {
    return toActionError(error);
  }
  redirect(destination);
}

export async function cancelLoginChallengeAction(): Promise<void> {
  await clearChallengeCookie();
  redirect("/entrar");
}

export async function registerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const { ip, userAgent } = await currentRequestMeta();
    await enforceRateLimit({ key: `register:ip:${ip}`, limit: 5, windowSeconds: 60 * 60 });
    const input = parseOrThrow(registerSchema, {
      name: form.get("name"),
      email: form.get("email"),
      password: form.get("password"),
      organizationName: form.get("organizationName"),
      country: form.get("country"),
    });
    const { userId, organizationId } = await registerOrganizer(db, input);
    await startSession(userId, organizationId, userAgent);
  } catch (error) {
    return toActionError(error, values);
  }
  redirect("/app");
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/entrar");
}

/* ---------------------------------------------------- Recuperação de password (ADR-0018) */

const RESET_SENT =
  "Se existir uma conta com este email, enviámos um link para definir uma nova password. O link expira em 60 minutos.";

export async function requestPasswordResetAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const { ip } = await currentRequestMeta();
    const email = String(form.get("email") ?? "").trim().toLowerCase().slice(0, 254);
    await enforceRateLimit(
      { key: `pwreset:ip:${ip}`, limit: 10, windowSeconds: 15 * 60 },
      { key: `pwreset:email:${sha256Hex(email)}`, limit: 3, windowSeconds: 60 * 60 },
    );
    await requestPasswordReset(db, { email });
  } catch (error) {
    return toActionError(error, values);
  }
  // A mesma resposta exista ou não a conta.
  return { ok: true, message: RESET_SENT };
}

export async function resetPasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { ip } = await currentRequestMeta();
    await enforceRateLimit({ key: `pwreset-set:ip:${ip}`, limit: 20, windowSeconds: 15 * 60 });
    const token = String(form.get("token") ?? "").slice(0, 200);
    await resetPassword(db, getEnv().ORDER_ACCESS_SECRET, token, { password: form.get("password"), confirm: form.get("confirm") });
  } catch (error) {
    return toActionError(error);
  }
  redirect("/entrar?recuperada=1");
}
