import type { PaymentProvider, PrismaClient } from "@prisma/client";
import { AppError } from "@/shared/domain/errors";
import { isUniqueViolation } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import { getMetrics } from "@/shared/infrastructure/metrics";
import type { QrSigner } from "@/modules/ticketing/application/issue-tickets";
import { type PaymentGateway, WebhookVerificationError } from "../domain/gateway";
import { applyPaymentEvent, type ConfirmationOutcome } from "./confirm-payment";
import { applyRefundEvent, type RefundEventOutcome } from "./refunds";

export type WebhookResult =
  | { status: "processed"; outcome: ConfirmationOutcome | RefundEventOutcome }
  | { status: "duplicate" };

type WebhookOutcome = "processed" | "duplicate" | "rejected" | "failed";

function countWebhook(provider: string, outcome: WebhookOutcome): void {
  try {
    getMetrics().webhooks.inc({ provider, outcome });
  } catch {
    /* métricas são best-effort */
  }
}

/**
 * Pipeline de webhooks:
 *  1. Verificação de assinatura e janela temporal (anti-replay) pelo adaptador.
 *  2. Deduplicação por (provider, event ID) — constraint única em `webhook_events`.
 *  3. Processamento transacional (pagamentos ou reembolsos); falhas ficam registadas e o provider
 *     pode reenviar.
 */
export async function processPaymentWebhook(
  db: PrismaClient,
  gateway: PaymentGateway,
  rawBody: string,
  headers: Headers,
  sign: QrSigner,
): Promise<WebhookResult> {
  let event;
  try {
    event = gateway.verifyWebhook(rawBody, headers);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      logger.warn("webhook.verification_failed", { provider: gateway.provider, reason: error.message });
      countWebhook(gateway.provider, "rejected");
      throw new AppError("UNAUTHENTICATED", "Webhook não autenticado.");
    }
    throw error;
  }

  const provider: PaymentProvider = gateway.provider;
  let record = await db.webhookEvent.findUnique({
    where: { provider_externalEventId: { provider, externalEventId: event.eventId } },
  });
  if (record?.status === "PROCESSED" || record?.status === "IGNORED") {
    countWebhook(provider, "duplicate");
    return { status: "duplicate" };
  }
  if (!record) {
    try {
      record = await db.webhookEvent.create({
        data: {
          provider,
          externalEventId: event.eventId,
          type: event.type,
          // Payload minimizado: apenas o necessário para reprocessamento/auditoria.
          payload: {
            providerReference: event.providerReference,
            amountMinor: event.amountMinor.toString(),
            currency: event.currency,
          },
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        countWebhook(provider, "duplicate");
        return { status: "duplicate" };
      }
      throw error;
    }
  }

  try {
    const outcome =
      event.type === "refund.succeeded" || event.type === "refund.failed"
        ? await applyRefundEvent(db, provider, event)
        : await applyPaymentEvent(db, provider, event, sign);
    await db.webhookEvent.update({
      where: { id: record.id },
      data: { status: "PROCESSED", processedAt: new Date(), attempts: { increment: 1 }, lastError: null },
    });
    logger.info("webhook.processed", { provider, eventId: event.eventId, outcome });
    countWebhook(provider, "processed");
    return { status: "processed", outcome };
  } catch (error) {
    await db.webhookEvent.update({
      where: { id: record.id },
      data: {
        status: "FAILED",
        attempts: { increment: 1 },
        lastError: error instanceof Error ? error.message.slice(0, 500) : "erro desconhecido",
      },
    });
    logger.error("webhook.processing_failed", { provider, eventId: event.eventId, error });
    countWebhook(provider, "failed");
    throw error instanceof AppError ? error : new AppError("UNAVAILABLE", "Falha ao processar webhook.");
  }
}
