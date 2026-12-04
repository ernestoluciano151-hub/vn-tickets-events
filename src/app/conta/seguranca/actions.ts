"use server";

import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import {
  confirmTotpEnrollment,
  disableMfa,
  regenerateRecoveryCodes,
  startTotpEnrollment,
} from "@/modules/identity/application/mfa";
import { revokeOtherSessions } from "@/modules/identity/application/sessions";
import { mfaDeps, requireAccount } from "@/modules/identity/infrastructure/next-session";
import { toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { recordAudit } from "@/shared/infrastructure/audit";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

const PATH = "/conta/seguranca";

async function limit(userId: string) {
  await enforceRateLimit({ key: `mfa-manage:user:${userId}`, limit: 15, windowSeconds: 15 * 60 });
}

export async function startEnrollmentAction(): Promise<ActionState> {
  try {
    const account = await requireAccount();
    await limit(account.userId);
    const { secret, uri } = await startTotpEnrollment(db, mfaDeps(), { id: account.userId, email: account.userEmail });
    const qrSvg = await QRCode.toString(uri, { type: "svg", errorCorrectionLevel: "M", margin: 1 });
    // O segredo só aparece nesta resposta (para quem não consegue ler o QR). Na BD fica cifrado.
    return { ok: true, data: { secret, qrSvg } };
  } catch (error) {
    return toActionError(error);
  }
}

export async function confirmEnrollmentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const account = await requireAccount();
    await limit(account.userId);
    const { recoveryCodes } = await confirmTotpEnrollment(
      db,
      mfaDeps(),
      { userId: account.userId, sessionId: account.sessionId },
      { password: form.get("password"), code: form.get("code") },
    );
    // Sem revalidatePath: a página manteria os códigos fora do ecrã antes de o utilizador os guardar.
    return { ok: true, data: { codes: recoveryCodes.join("\n") } };
  } catch (error) {
    return toActionError(error);
  }
}

export async function regenerateCodesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const account = await requireAccount();
    await limit(account.userId);
    const { recoveryCodes } = await regenerateRecoveryCodes(db, mfaDeps(), { userId: account.userId }, {
      password: form.get("password"),
      code: form.get("code"),
    });
    return { ok: true, data: { codes: recoveryCodes.join("\n") } };
  } catch (error) {
    return toActionError(error);
  }
}

export async function disableMfaAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const account = await requireAccount();
    await limit(account.userId);
    await disableMfa(db, mfaDeps(), { userId: account.userId }, { password: form.get("password"), code: form.get("code") });
    revalidatePath(PATH);
    return { ok: true, message: "Verificação em dois passos desativada." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function revokeOtherSessionsAction(): Promise<ActionState> {
  try {
    const account = await requireAccount();
    const { requestId } = await currentRequestMeta();
    const count = await revokeOtherSessions(db, account.userId, account.sessionId);
    await recordAudit(db, {
      actorUserId: account.userId,
      action: "auth.sessions_revoked",
      entityType: "User",
      entityId: account.userId,
      requestId,
      metadata: { count },
    });
    revalidatePath(PATH);
    return { ok: true, message: count === 1 ? "1 sessão terminada." : `${count} sessões terminadas.` };
  } catch (error) {
    return toActionError(error);
  }
}
