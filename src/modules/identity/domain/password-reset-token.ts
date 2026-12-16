import { createHmac } from "node:crypto";
import { safeEqual } from "@/shared/infrastructure/crypto";

/**
 * Token do link de recuperação de password (ADR-0018): `<id>.<HMAC(secret, "password-reset:" + id)>`.
 * Não é guardado em lado nenhum (nem na BD, nem na fila de emails): é derivado quando o email é
 * gerado e verificado quando o link é aberto. O prefixo separa-o dos links de pedidos que usam o
 * mesmo segredo (`ORDER_ACCESS_SECRET`); rodar o segredo invalida os links pendentes.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function mac(secret: string, id: string): string {
  if (!secret || secret.length < 32) throw new Error("Segredo dos links inválido");
  return createHmac("sha256", secret).update(`password-reset:${id}`).digest("base64url");
}

export function passwordResetToken(secret: string, resetId: string): string {
  return `${resetId}.${mac(secret, resetId)}`;
}

/** Devolve o id do pedido se o token for autêntico (não verifica validade nem uso). */
export function parsePasswordResetToken(secret: string, token: string | null | undefined): string | null {
  if (!token || token.length > 120) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot);
  if (!UUID.test(id)) return null;
  return safeEqual(mac(secret, id), token.slice(dot + 1)) ? id : null;
}
