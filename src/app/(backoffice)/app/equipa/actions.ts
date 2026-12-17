"use server";

import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { z } from "zod";
import { revokeDevice } from "@/modules/checkin/application/offline-devices";
import {
  createInvitation,
  removeMember,
  resendInvitationEmail,
  revokeInvitation,
  revokeMemberSessions,
  setMemberSuspended,
  updateMember,
} from "@/modules/identity/application/team";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { emailRenderDeps } from "@/modules/notifications/infrastructure/app-deps";
import { isEmailSimulated } from "@/modules/notifications/infrastructure/registry";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const uuid = z.uuid();
const PATH = "/app/equipa";

export async function inviteMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("member.manage");
    await enforceRateLimit({ key: `invite:user:${ctx.userId}`, limit: 30, windowSeconds: 60 * 60 });
    const { token, expiresAt } = await createInvitation(
      db,
      ctx,
      {
        name: form.get("name"),
        email: form.get("email"),
        role: form.get("role"),
        assignedGateId: form.get("assignedGateId"),
      },
      { linkSecret: emailRenderDeps().linkSecret },
    );
    const url = new URL(`/convite/${token}`, getEnv().APP_URL).toString();
    const qrSvg = await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 1 });
    revalidatePath(PATH);
    // O link não fica guardado (só o hash do token); o email volta a derivá-lo no envio (ADR-0019).
    return {
      ok: true,
      message: "Convite criado.",
      data: {
        url,
        qrSvg,
        expiresAt: expiresAt.toISOString(),
        name: values.name ?? "",
        email: (values.email ?? "").trim().toLowerCase(),
        simulated: isEmailSimulated() ? "1" : "",
      },
    };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function updateMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("member.manage");
    await updateMember(db, ctx, {
      membershipId: form.get("membershipId"),
      role: form.get("role"),
      assignedGateId: form.get("assignedGateId"),
    });
    revalidatePath(PATH);
    return { ok: true, message: "Membro atualizado." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function memberCommandAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("member.manage");
    const membershipId = uuid.parse(form.get("membershipId"));
    const command = z.enum(["suspend", "reactivate", "remove", "disconnect"]).parse(form.get("command"));
    let message: string;
    switch (command) {
      case "suspend":
        await setMemberSuspended(db, ctx, membershipId, true);
        message = "Acesso suspenso e sessões terminadas.";
        break;
      case "reactivate":
        await setMemberSuspended(db, ctx, membershipId, false);
        message = "Acesso reativado.";
        break;
      case "remove":
        await removeMember(db, ctx, membershipId);
        message = "Membro removido da organização.";
        break;
      case "disconnect": {
        const n = await revokeMemberSessions(db, ctx, membershipId);
        message = n === 1 ? "1 sessão terminada." : `${n} sessões terminadas.`;
        break;
      }
    }
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (error) {
    return toActionError(error);
  }
}

export async function revokeInvitationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("member.manage");
    await revokeInvitation(db, ctx, uuid.parse(form.get("invitationId")));
    revalidatePath(PATH);
    return { ok: true, message: "Convite revogado." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function resendInvitationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("member.manage");
    const invitationId = uuid.parse(form.get("invitationId"));
    await enforceRateLimit({ key: `invite-resend:${invitationId}`, limit: 5, windowSeconds: 60 * 60 });
    const { queued } = await resendInvitationEmail(db, ctx, invitationId);
    revalidatePath(PATH);
    return { ok: true, message: queued ? "Email reenviado." : "O email já está a ser enviado." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function revokeDeviceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("gate.manage");
    await revokeDevice(db, ctx, uuid.parse(form.get("deviceId")));
    revalidatePath(PATH);
    return { ok: true, message: "Terminal revogado." };
  } catch (error) {
    return toActionError(error);
  }
}
