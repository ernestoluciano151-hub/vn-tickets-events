"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { issueShiftPin, revokeShiftPin } from "@/modules/checkin/application/shift-pins";
import { formatShiftPin } from "@/modules/checkin/domain/shift-pin";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const PATH = "/app/checkin/turnos";

export async function issueShiftPinAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("gate.manage");
    await enforceRateLimit({ key: `shift-pin:issue:${ctx.userId}`, limit: 60, windowSeconds: 60 * 60 });
    const issued = await issueShiftPin(db, ctx, getEnv().MFA_ENCRYPTION_KEY, {
      eventId: form.get("eventId"),
      userId: form.get("userId"),
    });
    revalidatePath(PATH);
    // O PIN só existe nesta resposta: a BD guarda apenas o HMAC.
    return {
      ok: true,
      message: "PIN de turno gerado.",
      data: {
        pin: formatShiftPin(issued.pin),
        operatorName: issued.operatorName,
        eventTitle: issued.eventTitle,
        expiresAt: issued.expiresAt.toISOString(),
      },
    };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function revokeShiftPinAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("gate.manage");
    await revokeShiftPin(db, ctx, z.string().parse(form.get("pinId")));
    revalidatePath(PATH);
    return { ok: true, message: "PIN revogado." };
  } catch (error) {
    return toActionError(error);
  }
}
