import { createHmac } from "node:crypto";
import { safeEqual } from "@/shared/infrastructure/crypto";

/**
 * Tokens dos links enviados por email (ADR-0018): `<id>.<HMAC(secret, "<finalidade>:" + id)>`.
 * Não são guardados na fila de emails: são derivados quando o email é gerado. A finalidade
 * separa-os entre si e dos links de pedidos que usam o mesmo segredo (`ORDER_ACCESS_SECRET`).
 *
 * - Recuperação de password: a BD guarda só o pedido; o token é verificado pela assinatura.
 * - Convites da equipa: a BD guarda o SHA-256 do token (como antes); o email volta a derivá-lo.
 */
type Purpose = "password-reset" | "invitation";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function mac(secret: string, purpose: Purpose, id: string): string {
  if (!secret || secret.length < 32) throw new Error("Segredo dos links inválido");
  return createHmac("sha256", secret).update(`${purpose}:${id}`).digest("base64url");
}

export function signedLinkToken(secret: string, purpose: Purpose, id: string): string {
  return `${id}.${mac(secret, purpose, id)}`;
}

/** Devolve o id se o token for autêntico para a finalidade (não verifica validade nem uso). */
export function parseSignedLinkToken(secret: string, purpose: Purpose, token: string | null | undefined): string | null {
  if (!token || token.length > 120) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot);
  if (!UUID.test(id)) return null;
  return safeEqual(mac(secret, purpose, id), token.slice(dot + 1)) ? id : null;
}

export const passwordResetToken = (secret: string, resetId: string) => signedLinkToken(secret, "password-reset", resetId);
export const parsePasswordResetToken = (secret: string, token: string | null | undefined) =>
  parseSignedLinkToken(secret, "password-reset", token);
export const invitationToken = (secret: string, invitationId: string) => signedLinkToken(secret, "invitation", invitationId);
