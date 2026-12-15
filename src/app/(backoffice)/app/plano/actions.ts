"use server";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import {
  type ChargeOutcome,
  changePlan,
  payOverdueNow,
  setCancelAtPeriodEnd,
  subscribe,
  verifyPendingCharge,
} from "@/modules/subscriptions/application/subscriptions";
import { PLANS, isPlanCode } from "@/modules/subscriptions/domain/plans";
import { getSubscriptionBillingGateway } from "@/modules/subscriptions/infrastructure/registry";
import { toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const PATH = "/app/plano";

async function manager() {
  const ctx = await requireAuth("subscription.manage");
  await enforceRateLimit({ key: `subscription:user:${ctx.userId}`, limit: 30, windowSeconds: 3600 });
  return ctx;
}

/** Mensagem para o resultado de uma cobrança (o motivo de uma recusa vem do provider). */
async function chargeMessage(organizationId: string, idempotencyKey: string | null, status: ChargeOutcome, success: string): Promise<ActionState> {
  if (status === "SUCCEEDED") return { ok: true, message: success };
  if (status === "PENDING") return { ok: false, message: "O pagamento está por confirmar. Verifique-o daqui a 2 minutos nesta página." };
  const charge = idempotencyKey
    ? await db.subscriptionCharge.findFirst({ where: { organizationId, idempotencyKey }, select: { failureReason: true } })
    : await db.subscriptionCharge.findFirst({ where: { organizationId, status: "FAILED" }, orderBy: { createdAt: "desc" }, select: { failureReason: true } });
  return { ok: false, message: `O pagamento foi recusado${charge?.failureReason ? `: ${charge.failureReason}` : "."} O plano não mudou.` };
}

export async function planAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const input = { plan: form.get("plan"), interval: form.get("interval"), idempotencyKey: form.get("idempotencyKey") };
  const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey : null;
  const name = isPlanCode(input.plan) ? PLANS[input.plan].name : "plano";
  try {
    const ctx = await manager();
    if (form.get("mode") === "subscribe") {
      const r = await subscribe(db, ctx, getSubscriptionBillingGateway, input);
      revalidatePath(PATH);
      return chargeMessage(ctx.organizationId, key, r.status, `Plano ${name} ativo. Obrigado!`);
    }
    const r = await changePlan(db, ctx, getSubscriptionBillingGateway, input);
    revalidatePath(PATH);
    if (r.kind === "unchanged") return { ok: true, message: "Mantém o plano atual. A mudança marcada foi anulada." };
    if (r.kind === "scheduled") return { ok: true, message: `Mudança marcada para a próxima renovação. Até lá mantém o plano atual.` };
    return chargeMessage(ctx.organizationId, key, r.status, `Plano ${name} ativo a partir de agora.`);
  } catch (error) {
    return toActionError(error);
  }
}

export async function cancelSubscriptionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const cancel = form.get("cancel") === "true";
  try {
    const ctx = await manager();
    await setCancelAtPeriodEnd(db, ctx, cancel);
    revalidatePath(PATH);
    return { ok: true, message: cancel ? "Subscrição cancelada no fim do período. Até lá tudo continua a funcionar." : "Subscrição retomada." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function payOverdueAction(): Promise<ActionState> {
  try {
    const ctx = await manager();
    const status = await payOverdueNow(db, ctx, getSubscriptionBillingGateway);
    revalidatePath(PATH);
    return chargeMessage(ctx.organizationId, null, status, "Pagamento confirmado. O plano foi renovado.");
  } catch (error) {
    return toActionError(error);
  }
}

export async function verifyChargeAction(): Promise<ActionState> {
  try {
    const ctx = await manager();
    const status = await verifyPendingCharge(db, ctx, getSubscriptionBillingGateway);
    revalidatePath(PATH);
    return chargeMessage(ctx.organizationId, null, status, "Pagamento confirmado.");
  } catch (error) {
    return toActionError(error);
  }
}
