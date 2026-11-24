import { NextResponse } from "next/server";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import { getGatewayForProvider, providerFromSlug } from "@/modules/payments/infrastructure/registry";
import { signQrToken } from "@/modules/ticketing/domain/qr-token";
import { getQrKeys } from "@/modules/ticketing/infrastructure/keys";
import { apiHandler } from "@/shared/application/http";
import { AppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";

const MAX_BODY_BYTES = 64 * 1024;

/**
 * POST /api/webhooks/payments/:provider — confirmação server-to-server de pagamentos.
 * A assinatura é verificada sobre o corpo bruto; deduplicação por event ID; idempotente.
 * 2xx = processado/duplicado; 4xx = rejeitado (não reenviar); 5xx = falha temporária (reenviar).
 */
export const POST = apiHandler("webhook.payments", async (request, context: { params: Promise<{ provider: string }> }) => {
  const { provider: slug } = await context.params;
  const provider = providerFromSlug(slug);
  if (!provider) throw new AppError("NOT_FOUND", "Provider desconhecido.");
  const gateway = getGatewayForProvider(provider);

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) throw new AppError("VALIDATION", "Payload demasiado grande.");
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) throw new AppError("VALIDATION", "Payload demasiado grande.");

  const keys = getQrKeys();
  const result = await processPaymentWebhook(db, gateway, rawBody, request.headers, (p) => signQrToken(keys, p));
  return NextResponse.json({ received: true, status: result.status });
});
