"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { verifySecondFactor } from "@/modules/identity/application/mfa";
import { markSessionMfaVerified } from "@/modules/identity/application/sessions";
import { mfaDeps, requireAccount } from "@/modules/identity/infrastructure/next-session";
import {
  extendTrial,
  type PlatformActor,
  reactivateOrganization,
  suspendOrganization,
} from "@/modules/platform/application/admin";
import { assignEnterprise, endEnterprise, updateEnterprise } from "@/modules/platform/application/enterprise";
import { formValues, toActionError } from "@/shared/application/action-helpers";
import type { ActionState } from "@/shared/application/action-state";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { countAuthFailure } from "@/shared/infrastructure/metrics";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";
import { safeAdminPath } from "./platform-session";

async function platformActor(): Promise<PlatformActor> {
  const account = await requireAccount();
  // A verificação completa (super-admin + 2FA + step-up) é feita no caso de uso, relida da BD.
  return { userId: account.userId, sessionId: account.sessionId };
}

/** Confirmação de identidade (step-up) para a área de plataforma. */
export async function stepUpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const destination = safeAdminPath(form.get("voltar"));
  try {
    const account = await requireAccount();
    if (!account.isSuperAdmin || !account.mfaEnabled) throw new AppError("FORBIDDEN", "Sem acesso à área de plataforma.");
    const { ip, requestId } = await currentRequestMeta();
    await enforceRateLimit(
      { key: `stepup:ip:${ip}`, limit: 20, windowSeconds: 15 * 60 },
      { key: `stepup:user:${account.userId}`, limit: 8, windowSeconds: 15 * 60 },
    );
    const method = await verifySecondFactor(db, mfaDeps(), account.userId, String(form.get("code") ?? "").slice(0, 32));
    if (!method) {
      countAuthFailure("platform_step_up");
      await recordAudit(db, { actorUserId: account.userId, action: "auth.mfa_failed", entityType: "User", entityId: account.userId, requestId, metadata: { context: "platform_step_up" } });
      throw new AppError("UNAUTHENTICATED", "Código inválido ou já utilizado.", { code: "Código inválido ou já utilizado." });
    }
    await markSessionMfaVerified(db, account.sessionId, account.userId);
    await recordAudit(db, { actorUserId: account.userId, action: "auth.step_up", entityType: "User", entityId: account.userId, requestId, metadata: { method } });
  } catch (error) {
    return toActionError(error);
  }
  redirect(destination);
}

function orgPath(id: unknown) {
  return typeof id === "string" ? `/admin/organizacoes/${id}` : "/admin/organizacoes";
}

export async function suspendOrganizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    await suspendOrganization(db, await platformActor(), { organizationId: form.get("organizationId"), reason: form.get("reason") });
    revalidatePath(orgPath(form.get("organizationId")));
    return { ok: true, message: "Organização suspensa. Os membros perderam o acesso." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function reactivateOrganizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    await reactivateOrganization(db, await platformActor(), { organizationId: form.get("organizationId"), reason: form.get("reason") });
    revalidatePath(orgPath(form.get("organizationId")));
    return { ok: true, message: "Organização reativada." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function extendTrialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const until = await extendTrial(db, await platformActor(), {
      organizationId: form.get("organizationId"),
      days: form.get("days"),
      reason: form.get("reason"),
    });
    revalidatePath(orgPath(form.get("organizationId")));
    return { ok: true, message: `Período experimental prolongado até ${new Intl.DateTimeFormat("pt-PT", { dateStyle: "medium" }).format(until)}.` };
  } catch (error) {
    return toActionError(error, values);
  }
}

const fullDate = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long" });

function contractInput(form: FormData) {
  const field = (k: string) => form.get(k) ?? undefined;
  return {
    organizationId: field("organizationId"),
    contractReference: field("contractReference"),
    validUntil: field("validUntil"),
    interval: field("interval"),
    price: field("price"),
    maxActiveEvents: field("maxActiveEvents"),
    maxGateTeam: field("maxGateTeam"),
    reason: field("reason"),
  };
}

export async function assignEnterpriseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    const { replacedPlan } = await assignEnterprise(db, await platformActor(), contractInput(form));
    revalidatePath(orgPath(form.get("organizationId")));
    const validUntil = String(form.get("validUntil") ?? "");
    return {
      ok: true,
      message: `Enterprise atribuído até ${fullDate.format(new Date(`${validUntil}T12:00:00Z`))}.${replacedPlan ? ` A subscrição ${replacedPlan} foi substituída.` : ""}`,
    };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function updateEnterpriseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    await updateEnterprise(db, await platformActor(), contractInput(form));
    revalidatePath(orgPath(form.get("organizationId")));
    return { ok: true, message: "Contrato Enterprise atualizado." };
  } catch (error) {
    return toActionError(error, values);
  }
}

export async function endEnterpriseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const values = formValues(form);
  try {
    await endEnterprise(db, await platformActor(), { organizationId: form.get("organizationId"), reason: form.get("reason") });
    revalidatePath(orgPath(form.get("organizationId")));
    return { ok: true, message: "Contrato Enterprise terminado. A bilheteira pública da organização fechou." };
  } catch (error) {
    return toActionError(error, values);
  }
}
