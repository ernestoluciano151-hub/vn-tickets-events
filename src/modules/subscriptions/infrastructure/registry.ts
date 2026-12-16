import { getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import { AppError } from "@/shared/domain/errors";
import type { SubscriptionBillingGateway } from "../domain/billing-gateway";
import { MockSubscriptionBillingGateway } from "./mock-billing-gateway";

/** Provider da cobrança das subscrições: só o simulado existe; sandbox/live ficam bloqueados (ADR-0017). */
export function getSubscriptionBillingGateway(): SubscriptionBillingGateway {
  if (getPaymentsMode() === "mock") return new MockSubscriptionBillingGateway();
  throw new AppError("INTEGRATION_DISABLED", "A cobrança de subscrições ainda não está disponível neste ambiente.");
}

export function isSubscriptionBillingSimulated(): boolean {
  try {
    return getPaymentsMode() === "mock";
  } catch {
    return true;
  }
}
