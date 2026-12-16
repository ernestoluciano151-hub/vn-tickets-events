"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import { retryEmail } from "@/modules/notifications/application/emails";
import { toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

export async function retryEmailAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("emailId") ?? "");
  try {
    const account = await requireAccount();
    await enforceRateLimit({ key: `platform-email:user:${account.userId}`, limit: 60, windowSeconds: 3600 });
    // Super-admin, 2FA e step-up são verificados no caso de uso, relidos da BD.
    await retryEmail(db, { userId: account.userId, sessionId: account.sessionId }, id);
  } catch (error) {
    return toActionError(error);
  }
  revalidatePath("/admin/emails");
  redirect(`/admin/emails/${id}?feito=reenviado`);
}
