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

export type WebhookEventType = "payment.succeeded" | "payment.failed" | "refund.succeeded" | "refund.failed";

export interface RefundInput {
  refundId: string;
  /** Enviada ao provider: repetir o pedido com a mesma chave nunca devolve o dinheiro duas vezes. */
  idempotencyKey: string;
  paymentProviderReference: string;
  amount: Money;
  reason: string;
}

/**
 * Resposta do provider a um pedido de reembolso. PENDING = a confirmação chega mais tarde por webhook
 * (`refund.succeeded` / `refund.failed`), com `providerReference` igual ao devolvido aqui.
 */
export interface RefundResult {
  providerReference: string;
  status: "SUCCEEDED" | "PENDING" | "FAILED";
  failureReason?: string;
}

export interface VerifiedWebhookEvent {
  eventId: string;
  type: WebhookEventType;
  /** Referência do pagamento (eventos payment.*) ou do reembolso (eventos refund.*). */
  providerReference: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  failureReason?: string;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  /** Pede a devolução (total ou parcial) de um pagamento confirmado. Idempotente por `idempotencyKey`. */
  refund(input: RefundInput): Promise<RefundResult>;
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
