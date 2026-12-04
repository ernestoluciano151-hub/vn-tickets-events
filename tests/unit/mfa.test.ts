import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  generateTotpSecret,
  hotp,
  normalizeRecoveryCode,
  otpauthUri,
  parseSecondFactor,
  totpAt,
  verifyTotp,
} from "@/modules/identity/domain/totp";
import { keyedHash, open, seal } from "@/shared/infrastructure/secret-box";

describe("TOTP (RFC 6238)", () => {
  // Apêndice B do RFC 6238, SHA-1, segredo ASCII "12345678901234567890", 8 dígitos.
  const secret = Buffer.from("12345678901234567890");
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];

  it("reproduz os vetores de teste oficiais", () => {
    for (const [t, expected] of vectors) {
      expect(hotp(secret, BigInt(Math.floor(t / 30)), 8)).toBe(expected);
    }
  });

  it("6 dígitos = últimos 6 dígitos do vetor; base32 ida e volta", () => {
    const b32 = base32Encode(secret);
    expect(b32).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(b32).equals(secret)).toBe(true);
    expect(totpAt(b32, 59_000)).toBe("287082");
  });

  it("aceita ±1 passo, recusa fora da janela e formatos inválidos; devolve o passo aceite", () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    const now = 1_800_000_000_000;
    const code = totpAt(s, now);
    expect(verifyTotp(s, code, now)).toBe(BigInt(Math.floor(now / 30_000)));
    expect(verifyTotp(s, code, now + 30_000)).not.toBeNull();
    expect(verifyTotp(s, code, now - 30_000)).not.toBeNull();
    expect(verifyTotp(s, code, now + 95_000)).toBeNull();
    expect(verifyTotp(s, "12345", now)).toBeNull();
    expect(verifyTotp(s, "abcdef", now)).toBeNull();
  });

  it("URI otpauth com emissor e conta codificados", () => {
    const uri = otpauthUri("ABCDEFGH", "ana@exemplo.test");
    expect(uri.startsWith("otpauth://totp/VN%20TICKETS%3Aana%40exemplo.test?")).toBe(true);
    expect(new URL(uri).searchParams.get("secret")).toBe("ABCDEFGH");
    expect(new URL(uri).searchParams.get("issuer")).toBe("VN TICKETS");
  });
});

describe("códigos de recuperação", () => {
  it("formato XXXXX-XXXXX; normalização tolerante (minúsculas, espaços, O/I/L)", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(normalizeRecoveryCode(code.toLowerCase().replace("-", " "))).toBe(code);
    expect(normalizeRecoveryCode("abcde-fgh0o")).toBe("ABCDE-FGH00");
    expect(normalizeRecoveryCode("i1l11-22222")).toBe("11111-22222");
    expect(normalizeRecoveryCode("curto")).toBeNull();
  });

  it("distingue código da app, código de recuperação e lixo", () => {
    expect(parseSecondFactor(" 123 456 ")).toEqual({ kind: "totp", code: "123456" });
    expect(parseSecondFactor("abcde-12345")).toEqual({ kind: "recovery", code: "ABCDE-12345" });
    expect(parseSecondFactor("nada")).toEqual({ kind: "invalid" });
  });
});

describe("cifra de segredos (AES-256-GCM)", () => {
  const key = randomBytes(32).toString("base64url");

  it("cifra e decifra; o texto cifrado não contém o segredo e muda a cada cifra", () => {
    const a = seal(key, "SEGREDO-TOTP", "totp:user-1");
    const b = seal(key, "SEGREDO-TOTP", "totp:user-1");
    expect(a).not.toBe(b);
    expect(a).not.toContain("SEGREDO");
    expect(a.startsWith("v1.")).toBe(true);
    expect(open(key, a, "totp:user-1")).toBe("SEGREDO-TOTP");
  });

  it("falha com outro dono (AAD), outra chave ou texto adulterado", () => {
    const sealed = seal(key, "SEGREDO-TOTP", "totp:user-1");
    expect(() => open(key, sealed, "totp:user-2")).toThrow();
    expect(() => open(randomBytes(32).toString("base64url"), sealed, "totp:user-1")).toThrow();
    const [v, iv, body] = sealed.split(".");
    const flipped = Buffer.from(body, "base64url");
    flipped[0] ^= 1;
    expect(() => open(key, `${v}.${iv}.${flipped.toString("base64url")}`, "totp:user-1")).toThrow();
  });

  it("HMAC por finalidade: a mesma entrada dá valores diferentes em finalidades diferentes", () => {
    expect(keyedHash(key, "a", "x")).toBe(keyedHash(key, "a", "x"));
    expect(keyedHash(key, "a", "x")).not.toBe(keyedHash(key, "b", "x"));
  });
});
