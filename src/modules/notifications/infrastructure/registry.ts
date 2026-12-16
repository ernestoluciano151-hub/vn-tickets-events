import { AppError } from "@/shared/domain/errors";
import type { EmailGateway } from "../domain/email-gateway";
import { MockEmailGateway } from "./mock-email-gateway";

/**
 * EMAIL_MODE: `mock` (por omissão) ou `live`. Não há fornecedor real ligado: `live` recusa com
 * INTEGRATION_DISABLED e as mensagens ficam por enviar (visíveis na plataforma) até existir um.
 * Lê `process.env` diretamente porque também corre no worker.
 */
export function getEmailMode(): "mock" | "live" {
  const mode = process.env.EMAIL_MODE ?? "mock";
  if (mode !== "mock" && mode !== "live") throw new Error("EMAIL_MODE inválido");
  return mode;
}

export function getEmailGateway(): EmailGateway {
  if (getEmailMode() === "mock") return new MockEmailGateway();
  throw new AppError("INTEGRATION_DISABLED", "Nenhum fornecedor de email está configurado neste ambiente.");
}

export function isEmailSimulated(): boolean {
  try {
    return getEmailMode() === "mock";
  } catch {
    return true;
  }
}
