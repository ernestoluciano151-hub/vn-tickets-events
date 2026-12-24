"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createBatch, createEvent, createGate, publishEvent, setBatchStatus } from "@/modules/events/application/events";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { db } from "@/shared/infrastructure/db";

const uuid = z.uuid();

export async function createEventAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  let id: string;
  try {
    const ctx = await requireAuth("event.write");
    const event = await createEvent(db, ctx, values);
    id = event.id;
  } catch (error) {
    return toActionError(error, values);
  }
  redirect(`/app/eventos/${id}`);
}

export async function createBatchAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("batch.write");
    const eventId = uuid.parse(form.get("eventId"));
    await createBatch(db, ctx, eventId, values);
    revalidatePath(`/app/eventos/${eventId}`);
    return { ok: true, message: "Lote criado em rascunho. Coloque-o à venda quando estiver pronto." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function setBatchStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("batch.write");
    const batchId = uuid.parse(form.get("batchId"));
    const to = z.enum(["ON_SALE", "PAUSED", "CLOSED"]).parse(form.get("to"));
    const eventId = uuid.parse(form.get("eventId"));
    await setBatchStatus(db, ctx, batchId, to);
    revalidatePath(`/app/eventos/${eventId}`);
    return { ok: true };
  } catch (error) {
    return toActionError(error);
  }
}

export async function publishEventAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ctx = await requireAuth("event.write");
    const eventId = uuid.parse(form.get("eventId"));
    await publishEvent(db, ctx, eventId);
    revalidatePath(`/app/eventos/${eventId}`);
    return { ok: true, message: "Evento publicado na bilheteira." };
  } catch (error) {
    return toActionError(error);
  }
}

export async function createGateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const ctx = await requireAuth("gate.manage");
    const eventId = uuid.parse(form.get("eventId"));
    await createGate(db, ctx, eventId, form.get("name"));
    revalidatePath(`/app/eventos/${eventId}`);
    return { ok: true, message: "Portaria criada." };
  } catch (error) {
    return toActionError(error, values);
  }
}
