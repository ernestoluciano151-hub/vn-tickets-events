"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCheckoutGateway } from "@/modules/payments/infrastructure/registry";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { previewCoupon } from "@/modules/ticketing/application/coupons";
import { checkoutRules, couponPreviewRules, withCouponGuessLimit } from "@/modules/ticketing/application/purchase-limits";
import { currentBuyerOrigin } from "@/modules/ticketing/infrastructure/buyer-origin";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { getEnv } from "@/shared/infrastructure/env";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

export async function checkoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  let redirectTo: string;
  try {
    const env = getEnv();
    const origin = await currentBuyerOrigin();
    await enforceRateLimit(...checkoutRules(origin));

    const items: { batchId: string; quantity: number }[] = [];
    for (const [key, value] of form.entries()) {
      if (key.startsWith("qty:") && typeof value === "string") {
        items.push({ batchId: key.slice(4), quantity: Number.parseInt(value, 10) || 0 });
      }
    }

    const checkout = () =>
      startCheckout(
        db,
        {
          eventSlug: form.get("eventSlug"),
          idempotencyKey: form.get("idempotencyKey"),
          buyerName: form.get("buyerName"),
          buyerEmail: form.get("buyerEmail"),
          buyerTaxId: form.get("buyerTaxId") ?? undefined,
          couponCode: form.get("couponCode") ?? undefined,
          items,
        },
        {
          gateway: getCheckoutGateway(),
          reservationMinutes: env.CHECKOUT_RESERVATION_MINUTES,
          orderAccessSecret: env.ORDER_ACCESS_SECRET,
          origin,
        },
      );
    // O checkout também diz se um código existe: conta para o mesmo limite da pré-visualização.
    const result = form.get("couponCode")
      ? await withCouponGuessLimit(origin, String(form.get("eventSlug") ?? ""), checkout)
      : await checkout();

    // Cookie HttpOnly por pedido (nome inclui o código). path "/" é necessário: o redirect de uma
    // server action renderiza o destino no mesmo POST (ex.: /pagamento-simulado/...), e o browser
    // só envia cookies cujo path corresponde a esse URL — um path /pedido/<code> não chegava.
    const jar = await cookies();
    jar.set(`vn_order_${result.orderCode}`, result.accessToken, {
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    redirectTo = result.redirectUrl;
  } catch (error) {
    return toActionError(error, values);
  }
  redirect(redirectTo);
}

export interface CouponPreview {
  ok: boolean;
  message?: string;
  coupon?: { code: string; type: "PERCENTAGE" | "FIXED_AMOUNT"; value: string; batchIds: string[] };
}

/**
 * Pré-visualização do cupão no resumo da compra. Os códigos errados são limitados por sessão e por IP
 * para dificultar a adivinhação (ADR-0023); o desconto final é sempre recalculado no servidor durante o checkout.
 */
export async function previewCouponAction(eventSlug: string, code: string): Promise<CouponPreview> {
  try {
    if (typeof eventSlug !== "string" || typeof code !== "string") return { ok: false, message: "Código de cupão inválido." };
    const origin = await currentBuyerOrigin();
    await enforceRateLimit(...couponPreviewRules(origin));
    const c = await withCouponGuessLimit(origin, eventSlug, () => previewCoupon(db, eventSlug, code));
    return { ok: true, coupon: { code: c.code, type: c.type, value: c.value.toString(), batchIds: [...c.batchIds] } };
  } catch (error) {
    const state = toActionError(error);
    return { ok: false, message: state.fieldErrors?.couponCode ?? state.message };
  }
}
