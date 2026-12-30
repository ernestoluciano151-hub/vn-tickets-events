import "server-only";
import { unstable_rethrow } from "next/navigation";
import { isAppError, publicMessage } from "@/shared/domain/errors";
import { logger } from "@/shared/infrastructure/logger";
import type { ActionState } from "./action-state";

/** Converte uma exceção num estado de formulário seguro (sem detalhes internos). */
export function toActionError(error: unknown, values?: Record<string, string>): ActionState {
  // `redirect()` e `notFound()` são exceções do Next: sem sessão ou sem permissão, `requireAuth` usa-as
  // dentro do `try` das ações. Têm de seguir para o Next, não virar "erro inesperado" no formulário.
  unstable_rethrow(error);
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
