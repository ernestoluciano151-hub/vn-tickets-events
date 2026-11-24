"use server";

import { redirect } from "next/navigation";
import { authenticate, loginSchema, registerOrganizer, registerSchema } from "@/modules/identity/application/auth";
import { endSession, startSession } from "@/modules/identity/infrastructure/next-session";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { parseOrThrow } from "@/shared/application/validation";
import { recordAudit } from "@/shared/infrastructure/audit";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

export async function loginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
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
      await startSession(userId, null, userAgent);
      await recordAudit(db, { actorUserId: userId, action: "auth.login", entityType: "User", entityId: userId, requestId });
    } catch (error) {
      await recordAudit(db, { action: "auth.login_failed", entityType: "User", requestId, metadata: { reason: "invalid_credentials" } });
      throw error;
    }
  } catch (error) {
    return toActionError(error, values);
  }
  redirect("/app");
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
