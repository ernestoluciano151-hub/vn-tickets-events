import type { Money } from "@/shared/domain/money";

/**
 * Porta para o provider que cobra a subscrição da organização (ADR-0017).
 * Só existe o adaptador simulado. Um provider real (cartão, Multicaixa Express, MB WAY,
 * referência) terá provavelmente um fluxo com redirecionamento e webhook; será desenhado com a
 * documentação oficial e autorização explícita.
 */
export interface SubscriptionChargeInput {
  chargeId: string;
  /** Enviada ao provider: repetir o pedido nunca cobra duas vezes. */
  idempotencyKey: string;
  organizationId: string;
  amount: Money;
  description: string;
}

export interface SubscriptionChargeResult {
  status: "SUCCEEDED" | "FAILED";
  providerReference: string | null;
  failureReason?: string;
}

export interface SubscriptionBillingGateway {
  readonly name: string;
  charge(input: SubscriptionChargeInput): Promise<SubscriptionChargeResult>;
}
