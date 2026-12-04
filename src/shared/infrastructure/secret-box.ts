import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Cifra simétrica para segredos guardados na BD (ex.: segredos TOTP): AES-256-GCM com
 * IV aleatório e dados associados (AAD) que ligam o texto cifrado ao seu dono — um valor
 * copiado para outra linha deixa de decifrar. Formato: `v1.<iv>.<cifra+tag>` (base64url).
 * A chave vem do ambiente e nunca é guardada na BD.
 */

const VERSION = "v1";

function decodeKey(keyB64url: string): Buffer {
  const key = Buffer.from(keyB64url, "base64url");
  if (key.length !== 32) throw new Error("Chave de cifra inválida (esperados 32 bytes)");
  return key;
}

/** Subchave independente por finalidade (HKDF-SHA256). */
export function deriveKey(keyB64url: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", decodeKey(keyB64url), Buffer.alloc(0), `vn-tickets:${purpose}`, 32));
}

export function seal(keyB64url: string, plaintext: string, aad: string): string {
  const key = deriveKey(keyB64url, "secret-box");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString("base64url")}.${body.toString("base64url")}`;
}

export function open(keyB64url: string, sealed: string, aad: string): string {
  const [version, ivPart, bodyPart] = sealed.split(".");
  if (version !== VERSION || !ivPart || !bodyPart) throw new Error("Formato de segredo cifrado desconhecido");
  const key = deriveKey(keyB64url, "secret-box");
  const body = Buffer.from(bodyPart, "base64url");
  if (body.length < 17) throw new Error("Segredo cifrado truncado");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivPart, "base64url"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
}

/** HMAC com subchave própria — para valores de alta entropia que só precisam de comparação. */
export function keyedHash(keyB64url: string, purpose: string, value: string): string {
  return createHmac("sha256", deriveKey(keyB64url, purpose)).update(value).digest("hex");
}
