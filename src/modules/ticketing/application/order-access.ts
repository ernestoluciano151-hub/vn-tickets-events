import { createHmac } from "node:crypto";
import { safeEqual } from "@/shared/infrastructure/crypto";

/**
 * Token de acesso ao pedido para compradores sem conta: HMAC(secret, orderId).
 * Determinístico (pode ser reemitido em reenvios idempotentes) e sem armazenamento.
 * Rodar ORDER_ACCESS_SECRET invalida todos os links anteriores.
 */
export function orderAccessToken(secret: string, orderId: string): string {
  if (!secret || secret.length < 32) throw new Error("ORDER_ACCESS_SECRET inválido");
  return createHmac("sha256", secret).update(`order-access:${orderId}`).digest("base64url");
}

export function verifyOrderAccessToken(secret: string, orderId: string, token: string | null | undefined): boolean {
  if (!token || token.length > 100) return false;
  return safeEqual(orderAccessToken(secret, orderId), token);
}
