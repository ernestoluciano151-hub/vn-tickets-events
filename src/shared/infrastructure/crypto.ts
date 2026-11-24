import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hmacSha256Hex(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

// Crockford base32 sem caracteres ambíguos (0/O, 1/I/L, U).
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Código público imprevisível, ex.: "VN-7KQ4-M2XD" (40 bits de entropia por omissão). */
export function publicCode(prefix: string, groups = 2, groupSize = 4): string {
  const length = groups * groupSize;
  const bytes = randomBytes(length);
  let raw = "";
  for (let i = 0; i < length; i++) raw += ALPHABET[bytes[i] & 31];
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) parts.push(raw.slice(g * groupSize, (g + 1) * groupSize));
  return `${prefix}-${parts.join("-")}`;
}

export function slugify(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
