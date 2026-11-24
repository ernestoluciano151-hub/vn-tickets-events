"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCheckoutGateway } from "@/modules/payments/infrastructure/registry";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { getEnv } from "@/shared/infrastructure/env";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

export async function checkoutAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  let redirectTo: string;
  try {
    const { ip } = await currentRequestMeta();
    await enforceRateLimit({ key: `checkout:ip:${ip}`, limit: 15, windowSeconds: 60 });
    const env = getEnv();

    const items: { batchId: string; quantity: number }[] = [];
    for (const [key, value] of form.entries()) {
      if (key.startsWith("qty:") && typeof value === "string") {
        items.push({ batchId: key.slice(4), quantity: Number.parseInt(value, 10) || 0 });
      }
    }

    const result = await startCheckout(
      db,
      {
        eventSlug: form.get("eventSlug"),
        idempotencyKey: form.get("idempotencyKey"),
        buyerName: form.get("buyerName"),
        buyerEmail: form.get("buyerEmail"),
        buyerTaxId: form.get("buyerTaxId") ?? undefined,
        items,
      },
      {
        gateway: getCheckoutGateway(),
        reservationMinutes: env.CHECKOUT_RESERVATION_MINUTES,
        orderAccessSecret: env.ORDER_ACCESS_SECRET,
      },
    );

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
