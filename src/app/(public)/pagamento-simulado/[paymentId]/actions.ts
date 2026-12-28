"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";
import { buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { getGatewayForProvider, getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import { mockPaymentRules } from "@/modules/ticketing/application/purchase-limits";
import { signQrToken } from "@/modules/ticketing/domain/qr-token";
import { getQrKeys } from "@/modules/ticketing/infrastructure/keys";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { currentRequestMeta } from "@/shared/infrastructure/request";

/**
 * SIMULADOR (apenas PAYMENTS_MODE=mock): faz o papel do provider e envia um webhook assinado
 * que percorre exatamente o mesmo pipeline de verificação/idempotência que um provider real.
 */
export async function simulatePaymentAction(form: FormData): Promise<void> {
  if (getPaymentsMode() !== "mock") throw new Error("Simulador indisponível");
  const paymentId = z.uuid().parse(form.get("paymentId"));
  const { ip } = await currentRequestMeta();
  await enforceRateLimit(...mockPaymentRules(ip, paymentId));

  const outcome = z.enum(["approve", "decline"]).parse(form.get("outcome"));
  const payment = await db.payment.findFirst({
    where: { id: paymentId, provider: "MOCK" },
    include: { order: { select: { publicCode: true } } },
  });
  if (!payment || !payment.providerReference) redirect("/");

  const secret = process.env.MOCK_PAYMENT_WEBHOOK_SECRET ?? "";
  const hook = buildMockWebhook(secret, {
    type: outcome === "approve" ? "payment.succeeded" : "payment.failed",
    providerReference: payment.providerReference,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    failureReason: outcome === "decline" ? "Recusado no simulador" : undefined,
  });
  const keys = getQrKeys();
  await processPaymentWebhook(db, getGatewayForProvider("MOCK"), hook.rawBody, hook.headers, (p) => signQrToken(keys, p));
  redirect(`/pedido/${payment.order.publicCode}`);
}
