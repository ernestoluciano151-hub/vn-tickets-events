import { AppError } from "@/shared/domain/errors";
import { networkOf } from "@/shared/domain/ip";
import { sha256Hex } from "@/shared/infrastructure/crypto";
import { limitFailures, type RateLimitRule } from "@/shared/infrastructure/rate-limit";
import { isUnknownCouponError } from "./coupons";
import type { BuyerOrigin } from "./hold-quota";

/**
 * Limites de velocidade da compra (ADR-0023). Os operadores móveis põem muitos compradores atrás do
 * mesmo IP, por isso:
 *  - o limite apertado é por sessão de compra (um browser);
 *  - sem sessão válida, aplica-se por IP o limite antigo, que é apertado;
 *  - o teto por IP só trava volumes que o servidor também não aguentaria.
 * A regra da sessão vem primeiro: um browser abusivo é recusado sem gastar o teto partilhado do IP.
 */

/** 5 por segundo: o ritmo total de compras com que o servidor foi ensaiado (ADR-0022). */
const IP_CEILING_PER_MINUTE = 300;

function perBuyer(scope: string, origin: BuyerOrigin, windowSeconds: number, limits: { session: number; noSession: number }): RateLimitRule {
  return origin.sessionId
    ? { key: `${scope}:session:${origin.sessionId}`, limit: limits.session, windowSeconds }
    : { key: `${scope}:ip-nosession:${networkOf(origin.ip)}`, limit: limits.noSession, windowSeconds };
}

const ipCeiling = (scope: string, ip: string): RateLimitRule => ({
  key: `${scope}:ip:${networkOf(ip)}`,
  limit: IP_CEILING_PER_MINUTE,
  windowSeconds: 60,
});

export function checkoutRules(origin: BuyerOrigin): RateLimitRule[] {
  return [perBuyer("checkout", origin, 60, { session: 10, noSession: 15 }), ipCeiling("checkout", origin.ip)];
}

export function couponPreviewRules(origin: BuyerOrigin): RateLimitRule[] {
  return [perBuyer("coupon-preview", origin, 60, { session: 20, noSession: 15 }), ipCeiling("coupon-preview", origin.ip)];
}

/** Simulador de pagamento (só PAYMENTS_MODE=mock): apertado por pagamento, com o mesmo teto por IP. */
export function mockPaymentRules(ip: string, paymentId: string): RateLimitRule[] {
  return [{ key: `mockpay:payment:${paymentId}`, limit: 10, windowSeconds: 60 }, ipCeiling("mockpay", ip)];
}

const COUPON_WINDOW_SECONDS = 10 * 60;

/**
 * Trava a adivinhação de cupões: só contam os códigos que não existem, somando a pré-visualização e o
 * checkout. Assim, muitos compradores com o mesmo IP e um código válido não se bloqueiam uns aos outros.
 */
export async function withCouponGuessLimit<T>(origin: BuyerOrigin, eventSlug: string, run: () => Promise<T>): Promise<T> {
  // O slug vem do cliente: na chave vai um hash curto, de tamanho fixo.
  const event = sha256Hex(eventSlug).slice(0, 16);
  const rules: RateLimitRule[] = [
    perBuyer("coupon-guess", origin, COUPON_WINDOW_SECONDS, { session: 10, noSession: 20 }),
    { key: `coupon-guess:ip-event:${event}:${networkOf(origin.ip)}`, limit: 100, windowSeconds: COUPON_WINDOW_SECONDS },
  ];
  return limitFailures(rules, isUnknownCouponError, run, () => {
    const message = "Demasiados códigos errados. Continue sem cupão ou tente novamente dentro de alguns minutos.";
    return new AppError("RATE_LIMITED", message, { couponCode: message });
  });
}
