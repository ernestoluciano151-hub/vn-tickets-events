"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { approvePayout, rejectPayout, retryPayout } from "@/modules/payments/application/payouts";
import { getPayoutGateway } from "@/modules/payments/infrastructure/registry";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import type { PlatformActor } from "@/modules/platform/application/admin";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const PATH = "/admin/levantamentos";

async function actor(): Promise<PlatformActor> {
  const account = await requireAccount();
  // A verificação completa (super-admin + 2FA + step-up) é feita no caso de uso, relida da BD.
  await enforceRateLimit({ key: `platform-payout:user:${account.userId}`, limit: 60, windowSeconds: 3600 });
  return { userId: account.userId, sessionId: account.sessionId };
}

/** O cartão sai da fila depois da decisão: o resultado é mostrado no topo da página (`?feito=`). */
function done(result: string): never {
  revalidatePath(PATH);
  redirect(`${PATH}?feito=${result}`);
}

export async function approvePayoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let status: string;
  try {
    status = await approvePayout(db, await actor(), getPayoutGateway, String(form.get("payoutId") ?? ""));
  } catch (error) {
    return toActionError(error);
  }
  done(status.toLowerCase());
}

export async function retryPayoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let status: string;
  try {
    status = await retryPayout(db, await actor(), getPayoutGateway, String(form.get("payoutId") ?? ""));
  } catch (error) {
    return toActionError(error);
  }
  done(status.toLowerCase());
}

export async function rejectPayoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    await rejectPayout(db, await actor(), String(form.get("payoutId") ?? ""), { reason: values.reason });
  } catch (error) {
    return toActionError(error, values);
  }
  done("rejected");
}
