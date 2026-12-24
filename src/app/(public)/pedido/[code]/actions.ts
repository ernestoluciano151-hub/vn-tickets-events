"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { requestBuyerRefund } from "@/modules/payments/application/refunds";
import { verifyOrderAccessToken } from "@/modules/ticketing/application/order-access";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { AppError } from "@/shared/domain/errors";
import { networkOf } from "@/shared/domain/ip";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { enforceRateLimit, limitFailures } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

const CODE = /^VN-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

/** Pedido de reembolso do comprador. O acesso é o mesmo da página: cookie do pedido ou link privado. */
export async function requestRefundAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form, ["k"]);
  const code = String(form.get("orderCode") ?? "");
  try {
    if (!CODE.test(code)) throw new AppError("NOT_FOUND", "Pedido não encontrado.");
    const { ip } = await currentRequestMeta();
    await enforceRateLimit({ key: `refund-request:order:${code}`, limit: 5, windowSeconds: 3600 });
    const jar = await cookies();
    const k = form.get("k");
    const token = (typeof k === "string" && k) || jar.get(`vn_order_${code}`)?.value;
    // Por IP só contam os acessos recusados: num evento cancelado, muitos compradores com o mesmo IP
    // pedem reembolso ao mesmo tempo (ADR-0023).
    const order = await limitFailures(
      [{ key: `refund-request:ip:${networkOf(ip)}`, limit: 20, windowSeconds: 3600 }],
      () => true,
      async () => {
        const found = await db.order.findUnique({ where: { publicCode: code }, select: { id: true } });
        // Mesma resposta para pedido inexistente e token inválido.
        if (!found || !verifyOrderAccessToken(getEnv().ORDER_ACCESS_SECRET, found.id, token)) {
          throw new AppError("NOT_FOUND", "Pedido não encontrado.");
        }
        return found;
      },
    );
    await requestBuyerRefund(db, order.id, {
      ticketIds: form.getAll("ticketIds"),
      reason: values.reason,
      idempotencyKey: values.idempotencyKey,
    });
    revalidatePath(`/pedido/${code}`);
    return { ok: true, message: "Pedido de reembolso enviado. A equipa do organizador vai analisá-lo; acompanhe a decisão nesta página." };
  } catch (error) {
    return toActionError(error, values);
  }
}
