"use server";

import { redirect } from "next/navigation";
import { acceptInvitation } from "@/modules/identity/application/team";
import { beginLogin } from "@/modules/identity/application/auth";
import { endSession, setChallengeCookie, startSession } from "@/modules/identity/infrastructure/next-session";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { sha256Hex } from "@/shared/infrastructure/crypto";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

export async function acceptInvitationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form, ["password", "token"]);
  const token = String(form.get("token") ?? "").slice(0, 256);
  let destination = "/app";
  try {
    const { ip, userAgent } = await currentRequestMeta();
    // Limita tentativas de password contra contas existentes e abuso do endpoint.
    await enforceRateLimit(
      { key: `invite-accept:ip:${ip}`, limit: 20, windowSeconds: 15 * 60 },
      { key: `invite-accept:token:${sha256Hex(token).slice(0, 32)}`, limit: 8, windowSeconds: 15 * 60 },
    );
    const { userId, organizationId, role } = await acceptInvitation(db, {
      token,
      name: form.get("name") ?? undefined,
      password: form.get("password"),
    });
    // Termina qualquer sessão anterior neste browser antes de abrir a nova.
    await endSession();
    // Conta existente com 2FA: o convite e a password não chegam — falta o segundo fator.
    const step = await beginLogin(db, { userId, organizationId });
    if (step.mfaRequired) {
      await setChallengeCookie(step.challengeToken);
      destination = "/entrar/verificar";
    } else {
      await startSession(userId, organizationId, userAgent);
      if (role === "GATE_OPERATOR" || role === "GATE_CHIEF") destination = "/app/checkin";
    }
  } catch (error) {
    return toActionError(error, values);
  }
  redirect(destination);
}
