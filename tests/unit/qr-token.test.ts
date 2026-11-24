import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signQrToken, verifyQrToken, type QrKeys } from "@/modules/ticketing/domain/qr-token";

const pair = generateKeyPairSync("ed25519");
const keys: QrKeys = { privateKey: pair.privateKey, publicKey: pair.publicKey };
const other = generateKeyPairSync("ed25519");

describe("QR token Ed25519", () => {
  const payload = { t: randomUUID(), e: randomUUID(), v: 1 };

  it("assina e verifica; é determinístico", () => {
    const token = signQrToken(keys, payload);
    expect(token.startsWith("VN1.")).toBe(true);
    expect(signQrToken(keys, payload)).toBe(token);
    expect(verifyQrToken(keys, token)).toEqual(payload);
  });

  it("verifica apenas com a chave pública (dispositivo sem chave privada)", () => {
    const token = signQrToken(keys, payload);
    expect(verifyQrToken({ publicKey: pair.publicKey }, token)).toEqual(payload);
  });

  it("rejeita tokens adulterados, de outra chave ou malformados", () => {
    const token = signQrToken(keys, payload);
    const [p, body, sig] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ ...payload, t: randomUUID() })).toString("base64url");
    expect(verifyQrToken(keys, `${p}.${forgedBody}.${sig}`)).toBeNull();
    expect(verifyQrToken(keys, `${p}.${body}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(verifyQrToken({ publicKey: other.publicKey }, token)).toBeNull();
    expect(verifyQrToken(keys, "VN1.abc")).toBeNull();
    expect(verifyQrToken(keys, "qualquer-texto")).toBeNull();
    expect(verifyQrToken(keys, "x".repeat(600))).toBeNull();
  });

  it("a versão faz parte do token (rotação invalida o anterior)", () => {
    expect(signQrToken(keys, { ...payload, v: 2 })).not.toBe(signQrToken(keys, payload));
  });
});
