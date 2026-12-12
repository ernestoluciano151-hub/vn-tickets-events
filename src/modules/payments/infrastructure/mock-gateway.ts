import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hmacSha256Hex, safeEqual } from "@/shared/infrastructure/crypto";
import type {
  CreateCheckoutInput,
  CreateCheckoutResult,
  PaymentGateway,
  RefundInput,
  RefundResult,
  VerifiedWebhookEvent,
  WebhookEventType,
} from "../domain/gateway";
import { WebhookVerificationError } from "../domain/gateway";

/**
 * Gateway SIMULADO — apenas para desenvolvimento/demonstração (PAYMENTS_MODE=mock).
 * Reproduz o padrão de um provider real: checkout alojado + webhook assinado (HMAC-SHA256
 * com timestamp, tolerância de 5 minutos). Nunca representa um pagamento real.
 */
export const MOCK_SIGNATURE_HEADER = "x-mock-signature";
const TOLERANCE_SECONDS = 300;

const bodySchema = z.object({
  id: z.string().min(8).max(100),
  type: z.enum(["payment.succeeded", "payment.failed", "refund.succeeded", "refund.failed"]),
  data: z.object({
    providerReference: z.string().min(1).max(100),
    amountMinor: z.string().regex(/^\d{1,18}$/),
    currency: z.enum(["EUR", "AOA"]),
    failureReason: z.string().max(200).optional(),
  }),
});

export function signMockPayload(secret: string, rawBody: string, timestamp: number): string {
  return `t=${timestamp},v1=${hmacSha256Hex(secret, `${timestamp}.${rawBody}`)}`;
}

/** Constrói um webhook assinado — usado pelo simulador de checkout e pelos testes. */
export function buildMockWebhook(
  secret: string,
  input: { type: WebhookEventType; providerReference: string; amountMinor: bigint; currency: string; failureReason?: string },
  now = new Date(),
): { rawBody: string; headers: Headers } {
  const rawBody = JSON.stringify({
    id: `evt_mock_${randomUUID()}`,
    type: input.type,
    data: {
      providerReference: input.providerReference,
      amountMinor: input.amountMinor.toString(),
      currency: input.currency,
      ...(input.failureReason ? { failureReason: input.failureReason } : {}),
    },
  });
  const headers = new Headers({
    "content-type": "application/json",
    [MOCK_SIGNATURE_HEADER]: signMockPayload(secret, rawBody, Math.floor(now.getTime() / 1000)),
  });
  return { rawBody, headers };
}

export class MockPaymentGateway implements PaymentGateway {
  readonly provider = "MOCK" as const;

  constructor(private readonly secret: string) {
    if (!secret || secret.length < 32) throw new Error("MOCK_PAYMENT_WEBHOOK_SECRET inválido");
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult> {
    return {
      providerReference: `mock_${input.paymentId}`,
      redirectUrl: `/pagamento-simulado/${input.paymentId}`,
    };
  }

  /**
   * Reembolso SIMULADO: confirma no momento, com uma referência derivada da chave de idempotência
   * (repetir devolve a mesma referência, como num provider real). Nenhum dinheiro se move.
   */
  async refund(input: RefundInput): Promise<RefundResult> {
    return { providerReference: `mock_rf_${input.idempotencyKey}`, status: "SUCCEEDED" };
  }

  verifyWebhook(rawBody: string, headers: Headers, now = new Date()): VerifiedWebhookEvent {
    const header = headers.get(MOCK_SIGNATURE_HEADER);
    if (!header) throw new WebhookVerificationError("Assinatura em falta");
    const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
    const timestamp = Number(parts.t);
    if (!Number.isInteger(timestamp) || !parts.v1) throw new WebhookVerificationError("Assinatura malformada");
    if (Math.abs(Math.floor(now.getTime() / 1000) - timestamp) > TOLERANCE_SECONDS) {
      throw new WebhookVerificationError("Timestamp fora da janela de tolerância (possível replay)");
    }
    const expected = hmacSha256Hex(this.secret, `${timestamp}.${rawBody}`);
    if (!safeEqual(expected, parts.v1)) throw new WebhookVerificationError("Assinatura inválida");

    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new WebhookVerificationError("Corpo JSON inválido");
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) throw new WebhookVerificationError("Payload com formato inesperado");
    return {
      eventId: parsed.data.id,
      type: parsed.data.type,
      providerReference: parsed.data.data.providerReference,
      amountMinor: BigInt(parsed.data.data.amountMinor),
      currency: parsed.data.data.currency,
      failureReason: parsed.data.data.failureReason,
    };
  }
}
