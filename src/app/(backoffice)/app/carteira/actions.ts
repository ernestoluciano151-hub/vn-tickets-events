"use server";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { cancelPayout, requestPayout, setPayoutAccount } from "@/modules/payments/application/payouts";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const PATH = "/app/carteira";

export async function setPayoutAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  // O IBAN completo nunca é devolvido ao formulário (nem em caso de erro).
  const values = formValues(form, ["iban"]);
  try {
    const ctx = await requireAuth("finance.payout_account");
    await enforceRateLimit({ key: `payout-account:user:${ctx.userId}`, limit: 10, windowSeconds: 3600 });
    const { ibanMasked } = await setPayoutAccount(db, ctx, {
      currency: form.get("currency"),
      holderName: form.get("holderName"),
      iban: form.get("iban"),
    });
    revalidatePath(PATH);
    return { ok: true, message: `Conta guardada (${ibanMasked}). Por segurança, os levantamentos ficam bloqueados nas próximas 24 horas.` };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function requestPayoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("finance.payout");
    await enforceRateLimit({ key: `payout:user:${ctx.userId}`, limit: 20, windowSeconds: 3600 });
    await requestPayout(db, ctx, { currency: values.currency, amount: values.amount, idempotencyKey: values.idempotencyKey });
    revalidatePath(PATH);
    return { ok: true, message: "Pedido de levantamento enviado. A plataforma aprova e faz a transferência." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function cancelPayoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("finance.payout");
    await cancelPayout(db, ctx, String(form.get("payoutId") ?? ""));
    revalidatePath(PATH);
    return { ok: true, message: "Levantamento cancelado." };
  } catch (error) {
    return toActionError(error);
  }
}
