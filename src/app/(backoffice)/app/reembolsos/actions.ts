"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import {
  approveRefundRequest,
  createStaffRefund,
  rejectRefundRequest,
  retryRefund,
} from "@/modules/payments/application/refunds";
import { getGatewayForProvider } from "@/modules/payments/infrastructure/registry";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

const uuid = z.uuid();

const STATUS_MESSAGE = {
  SUCCEEDED: "Reembolso concluído. Os bilhetes foram anulados e o estorno ficou registado.",
  PROCESSING: "Bilhetes anulados. O reembolso aguarda a confirmação do processador de pagamentos.",
  FAILED: "Os bilhetes foram anulados, mas o processador recusou o reembolso. Veja o motivo e tente novamente.",
} as const;

function messageFor(status: string): string {
  return STATUS_MESSAGE[status as keyof typeof STATUS_MESSAGE] ?? "Reembolso registado.";
}

async function limit(userId: string) {
  await enforceRateLimit({ key: `refund:user:${userId}`, limit: 60, windowSeconds: 3600 });
}

function refresh(orderId?: string) {
  revalidatePath("/app/reembolsos");
  if (orderId) revalidatePath(`/app/reembolsos/pedido/${orderId}`);
}

export async function createRefundAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("finance.refund");
    await limit(ctx.userId);
    const id = uuid.parse(orderId);
    const { status } = await createStaffRefund(db, ctx, getGatewayForProvider, {
      orderId: id,
      ticketIds: form.getAll("ticketIds"),
      reason: values.reason,
      amount: values.amount,
      idempotencyKey: values.idempotencyKey,
    });
    refresh(id);
    return { ok: status !== "FAILED", message: messageFor(status) };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function approveRefundAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("finance.refund");
    await limit(ctx.userId);
    const refundId = uuid.parse(form.get("refundId"));
    const orderId = uuid.parse(form.get("orderId"));
    const { status } = await approveRefundRequest(db, ctx, getGatewayForProvider, refundId);
    refresh(orderId);
    return { ok: status !== "FAILED", message: messageFor(status) };
  } catch (error) {
    return toActionError(error);
  }
}

export async function rejectRefundAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("finance.refund");
    await limit(ctx.userId);
    const refundId = uuid.parse(form.get("refundId"));
    const orderId = uuid.parse(form.get("orderId"));
    await rejectRefundRequest(db, ctx, refundId, { reason: values.rejectionReason });
    refresh(orderId);
    return { ok: true, message: "Pedido recusado. O comprador vê o motivo na página do pedido." };
  } catch (error) {
    const state = toActionError(error, values);
    // O campo do formulário chama-se rejectionReason; o serviço valida "reason".
    if (state.fieldErrors?.reason) state.fieldErrors = { rejectionReason: state.fieldErrors.reason };
    return state;
  }
}

export async function retryRefundAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("finance.refund");
    await limit(ctx.userId);
    const refundId = uuid.parse(form.get("refundId"));
    const orderId = form.get("orderId");
    const { status } = await retryRefund(db, ctx, getGatewayForProvider, refundId);
    refresh(typeof orderId === "string" && uuid.safeParse(orderId).success ? orderId : undefined);
    return { ok: status !== "FAILED", message: messageFor(status) };
  } catch (error) {
    return toActionError(error);
  }
}
