import { loadQrKeys, type QrKeys } from "../domain/qr-token";

let cached: QrKeys | undefined;

/** Carrega as chaves Ed25519 a partir do ambiente (uma vez por processo). */
export function getQrKeys(): QrKeys {
  if (cached) return cached;
  const pub = process.env.TICKET_SIGNING_PUBLIC_KEY;
  if (!pub) throw new Error("TICKET_SIGNING_PUBLIC_KEY em falta");
  cached = loadQrKeys(process.env.TICKET_SIGNING_PRIVATE_KEY, pub);
  return cached;
}
