/**
 * Gera um ficheiro `.env` local a partir de `.env.example`, com segredos aleatórios.
 * - Nunca sobrescreve um `.env` existente.
 * - Nunca imprime os valores gerados.
 * Uso: npm run setup:env
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = resolve(root, ".env");

if (existsSync(target)) {
  console.error(".env já existe — nada foi alterado. Remova-o manualmente se quiser regenerar.");
  process.exit(1);
}

const secret = (bytes = 24) => randomBytes(bytes).toString("base64url");
const dbPassword = secret();
const redisPassword = secret();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const privPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const pubPem = publicKey.export({ format: "pem", type: "spki" }).toString();

const replacements: Record<string, string> = {
  POSTGRES_PASSWORD: dbPassword,
  REDIS_PASSWORD: redisPassword,
  MOCK_PAYMENT_WEBHOOK_SECRET: secret(32),
  ORDER_ACCESS_SECRET: secret(32),
  SEED_DEMO_PASSWORD: secret(12),
  TICKET_SIGNING_PRIVATE_KEY: Buffer.from(privPem).toString("base64"),
  TICKET_SIGNING_PUBLIC_KEY: Buffer.from(pubPem).toString("base64"),
};

const lines = readFileSync(resolve(root, ".env.example"), "utf8").split("\n");
const out = lines.map((line) => {
  const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (!match) return line;
  const [, key, value] = match;
  if (key in replacements) return `${key}=${replacements[key]}`;
  if (key === "DATABASE_URL" || key === "DATABASE_URL_TEST") {
    return `${key}=${value.replace("__CHANGE_ME__", encodeURIComponent(dbPassword))}`;
  }
  if (key === "REDIS_URL") {
    return `${key}=${value.replace("__CHANGE_ME__", encodeURIComponent(redisPassword))}`;
  }
  return line;
});

writeFileSync(target, out.join("\n"), { mode: 0o600 });
console.log(".env criado com segredos aleatórios (valores não mostrados).");
