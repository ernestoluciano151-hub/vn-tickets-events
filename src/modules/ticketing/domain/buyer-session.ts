import { hmacSha256Hex, randomToken, safeEqual } from "@/shared/infrastructure/crypto";

/**
 * Sessão de compra anónima (ADR-0023): cookie assinado, emitido quando o browser abre a página de um
 * evento. Serve só para limitar pedidos por browser atrás de um IP partilhado; não identifica ninguém,
 * não dá acesso a nada e não fica guardada. A assinatura obriga a abrir a página para obter uma.
 */
export const BUYER_SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;

export function buyerSessionCookieName(): string {
  return process.env.NODE_ENV === "production" ? "__Host-vn_buyer" : "vn_buyer";
}

const sign = (secret: string, body: string) => hmacSha256Hex(secret, `buyer-session:${body}`);

export function issueBuyerSession(secret: string, now = new Date()): string {
  const body = `${randomToken(16)}.${Math.floor(now.getTime() / 1000).toString(36)}`;
  return `${body}.${sign(secret, body)}`;
}

/** Devolve o identificador da sessão, ou `null` se for inválida ou tiver mais de 24 horas. */
export function readBuyerSession(secret: string, token: string | null | undefined, now = new Date()): string | null {
  const m = /^(([A-Za-z0-9_-]{22})\.([0-9a-z]{1,10}))\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!m || !safeEqual(sign(secret, m[1]), m[4])) return null;
  const age = now.getTime() / 1000 - Number.parseInt(m[3], 36);
  return age < BUYER_SESSION_MAX_AGE_SECONDS ? m[2] : null;
}
