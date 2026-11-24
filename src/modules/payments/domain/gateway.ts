import type { PaymentProvider } from "@prisma/client";
import type { CurrencyCode, Money } from "@/shared/domain/money";

/**
 * Porta (interface) para gateways de pagamento. A lógica de negócio nunca depende de SDKs
 * de fornecedores. Adaptadores reais (Multicaixa Express, MB WAY, Multibanco, cartão)
 * só serão implementados com documentação oficial e credenciais sandbox (ver docs/integrations).
 */
export interface CreateCheckoutInput {
  paymentId: string;
  orderPublicCode: string;
  amount: Money;
  description: string;
}

export interface CreateCheckoutResult {
  providerReference: string;
  /** URL para onde o comprador é enviado (checkout alojado pelo provider). */
  redirectUrl: string;
}

export type WebhookEventType = "payment.succeeded" | "payment.failed";

export interface VerifiedWebhookEvent {
  eventId: string;
  type: WebhookEventType;
  providerReference: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  failureReason?: string;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  /**
   * Verifica assinatura + janela temporal (anti-replay) e devolve o evento normalizado.
   * Lança WebhookVerificationError se a verificação falhar.
   */
  verifyWebhook(rawBody: string, headers: Headers, now?: Date): VerifiedWebhookEvent;
}

export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}
