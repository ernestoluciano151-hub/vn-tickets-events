"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { createCoupon, setCouponActive, updateCoupon } from "@/modules/ticketing/application/coupons";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";

const uuid = z.uuid();
const pathFor = (eventId: string) => `/app/eventos/${eventId}/cupoes`;

export async function createCouponAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("batch.write");
    const id = uuid.parse(form.get("eventId"));
    const coupon = await createCoupon(db, ctx, id, { ...values, batchIds: form.getAll("batchIds") });
    revalidatePath(pathFor(id));
    return { ok: true, message: `Cupão ${coupon.code} criado e ativo.` };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function updateCouponAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("batch.write");
    const eventId = uuid.parse(form.get("eventId"));
    await updateCoupon(db, ctx, uuid.parse(form.get("couponId")), values);
    revalidatePath(pathFor(eventId));
    return { ok: true, message: "Cupão atualizado." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function setCouponActiveAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("batch.write");
    const couponId = uuid.parse(form.get("couponId"));
    const eventId = uuid.parse(form.get("eventId"));
    await setCouponActive(db, ctx, couponId, form.get("active") === "true");
    revalidatePath(pathFor(eventId));
    return { ok: true };
  } catch (error) {
    return toActionError(error);
  }
}
