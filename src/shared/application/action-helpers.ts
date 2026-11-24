import "server-only";
import { isAppError, publicMessage } from "@/shared/domain/errors";
import { logger } from "@/shared/infrastructure/logger";
import type { ActionState } from "./action-state";

/** Converte uma exceção num estado de formulário seguro (sem detalhes internos). */
export function toActionError(error: unknown, values?: Record<string, string>): ActionState {
  if (isAppError(error)) {
    return { ok: false, message: error.message, fieldErrors: error.details ? { ...error.details } : undefined, values };
  }
  logger.error("action.unhandled", { error });
  return { ok: false, message: publicMessage(error), values };
}

export function formValues(form: FormData, exclude: readonly string[] = ["password"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) {
    if (typeof v === "string" && !exclude.includes(k) && !k.startsWith("$")) out[k] = v;
  }
  return out;
}
