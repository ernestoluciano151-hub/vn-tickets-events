import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";

/**
 * Token QR assinado com Ed25519 (assimétrico).
 *  - A chave privada existe apenas no servidor.
 *  - A chave pública pode ser distribuída a dispositivos de portaria (modo offline futuro).
 *  - Formato: "VN1.<payload base64url>.<assinatura base64url>"
 *  - Ed25519 é determinístico: o mesmo payload produz sempre o mesmo token, pelo que o
 *    servidor guarda apenas o hash e pode regenerar o token para apresentação.
 *  - Revogação: incrementar `v` (qrVersion) invalida tokens anteriores (hash diferente).
 */

export const QR_TOKEN_PREFIX = "VN1";

export interface QrPayload {
  /** ID do bilhete */
  t: string;
  /** ID do evento */
  e: string;
  /** Versão do QR (rotação/revogação) */
  v: number;
}

export interface QrKeys {
  privateKey?: KeyObject;
  publicKey: KeyObject;
}

export function loadQrKeys(privateKeyB64: string | undefined, publicKeyB64: string): QrKeys {
  const publicKey = createPublicKey(Buffer.from(publicKeyB64, "base64").toString("utf8"));
  if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("A chave pública de bilhetes tem de ser Ed25519");
  const privateKey = privateKeyB64
    ? createPrivateKey(Buffer.from(privateKeyB64, "base64").toString("utf8"))
    : undefined;
  if (privateKey && privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("A chave privada de bilhetes tem de ser Ed25519");
  }
  return { privateKey, publicKey };
}

export function signQrToken(keys: QrKeys, payload: QrPayload): string {
  if (!keys.privateKey) throw new Error("Chave privada indisponível para assinar bilhetes");
  const body = Buffer.from(JSON.stringify({ t: payload.t, e: payload.e, v: payload.v })).toString("base64url");
  const signingInput = `${QR_TOKEN_PREFIX}.${body}`;
  const signature = sign(null, Buffer.from(signingInput), keys.privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Devolve o payload se a assinatura for válida; caso contrário `null`. Nunca lança. */
export function verifyQrToken(keys: QrKeys, token: string): QrPayload | null {
  if (typeof token !== "string" || token.length > 512) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== QR_TOKEN_PREFIX) return null;
  const [prefix, body, signature] = parts;
  try {
    const ok = verify(null, Buffer.from(`${prefix}.${body}`), keys.publicKey, Buffer.from(signature, "base64url"));
    if (!ok) return null;
    const parsed: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const { t, e, v } = parsed as Record<string, unknown>;
    if (typeof t !== "string" || typeof e !== "string" || typeof v !== "number") return null;
    if (!UUID.test(t) || !UUID.test(e) || !Number.isInteger(v) || v < 1) return null;
    return { t, e, v };
  } catch {
    return null;
  }
}

export function looksLikeQrToken(input: string): boolean {
  return input.startsWith(`${QR_TOKEN_PREFIX}.`);
}
