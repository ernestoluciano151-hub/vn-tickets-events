import type { PaymentProvider } from "@prisma/client";
import { AppError } from "@/shared/domain/errors";
import type { PaymentGateway } from "../domain/gateway";
import type { PayoutGateway } from "../domain/payout-gateway";
import { MockPaymentGateway } from "./mock-gateway";
import { MockPayoutGateway } from "./mock-payout-gateway";

/**
 * Seleciona o gateway de acordo com PAYMENTS_MODE.
 *  - mock: gateway simulado.
 *  - sandbox/live: requer adaptadores reais — BLOQUEADOS até existir documentação oficial,
 *    contrato e credenciais (ver docs/integrations/payments.md).
 */
export function getPaymentsMode(): "mock" | "sandbox" | "live" {
  const mode = process.env.PAYMENTS_MODE ?? "mock";
  if (mode !== "mock" && mode !== "sandbox" && mode !== "live") throw new Error("PAYMENTS_MODE inválido");
  if (mode === "live" && process.env.PAYMENTS_LIVE_APPROVED !== "true") {
    throw new AppError("INTEGRATION_DISABLED", "Pagamentos reais não estão autorizados neste ambiente.");
  }
  return mode;
}

export function getCheckoutGateway(): PaymentGateway {
  const mode = getPaymentsMode();
  if (mode === "mock") return new MockPaymentGateway(process.env.MOCK_PAYMENT_WEBHOOK_SECRET ?? "");
  throw new AppError(
    "INTEGRATION_DISABLED",
    "Nenhum meio de pagamento real está configurado. Contacte o organizador.",
  );
}

export function getGatewayForProvider(provider: PaymentProvider): PaymentGateway {
  if (provider === "MOCK" && getPaymentsMode() === "mock") {
    return new MockPaymentGateway(process.env.MOCK_PAYMENT_WEBHOOK_SECRET ?? "");
  }
  throw new AppError("INTEGRATION_DISABLED", `Provider ${provider} não está disponível neste ambiente.`);
}

export function providerFromSlug(slug: string): PaymentProvider | null {
  const map: Record<string, PaymentProvider> = {
    mock: "MOCK",
    "multicaixa-express": "MULTICAIXA_EXPRESS",
    mbway: "MBWAY",
    multibanco: "MULTIBANCO",
    card: "CARD",
  };
  return map[slug] ?? null;
}

/** Provider dos levantamentos: só o simulado existe; os modos sandbox/live ficam bloqueados (ADR-0016). */
export function getPayoutGateway(): PayoutGateway {
  if (getPaymentsMode() === "mock") return new MockPayoutGateway();
  throw new AppError("INTEGRATION_DISABLED", "Levantamentos reais não estão disponíveis neste ambiente.");
}
