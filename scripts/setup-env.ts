/**
 * Gera um ficheiro `.env` local a partir de `.env.example`, com segredos aleatórios.
 * - Nunca sobrescreve um `.env` existente.
 * - Nunca imprime os valores gerados.
 * Uso: npm run setup:env
 *
 * `npm run setup:env -- --add-missing` acrescenta a um `.env` existente apenas as variáveis
 * de `.env.example` que ainda lá não estão (ex.: uma chave nova). Os valores existentes
 * nunca são alterados. Só gera valores para segredos independentes; as variáveis que
 * dependem de outras (URLs com password) têm de ser revistas à mão.
 *
 * `--production --url https://<domínio>` cria o `.env` de um servidor: NODE_ENV=production, um proxy
 * de confiança (Nginx) e sem base de testes nem dados de demonstração. Com `--behind-proxy`, para um servidor
 * onde outro proxy já ocupa as portas 80/443, usa as portas locais 3100 (app) e 3180 (Nginx). Corre só com Node ≥ 22.18, sem
 * instalar dependências (num servidor sem Node: ver docs/DEPLOYMENT.md).
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = resolve(root, ".env");
const addMissing = process.argv.includes("--add-missing");
const production = process.argv.includes("--production");
const behindProxy = process.argv.includes("--behind-proxy");

/** Origem pública do servidor. Só HTTPS: os cookies de sessão são `Secure` em produção. */
function productionUrl(): string {
  const raw = process.argv[process.argv.indexOf("--url") + 1];
  let url: URL | undefined;
  try {
    if (process.argv.includes("--url")) url = new URL(raw);
  } catch {
    // tratado abaixo
  }
  if (!url || url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username) {
    console.error("Com --production indique a origem pública: --url https://<domínio>");
    process.exit(1);
  }
  return url.origin;
}

const secret = (bytes = 24) => randomBytes(bytes).toString("base64url");
const exampleLines = readFileSync(resolve(root, ".env.example"), "utf8").split("\n");
const KEY_LINE = /^([A-Z0-9_]+)=(.*)$/;

/** Segredos que podem ser gerados isoladamente (sem dependerem de outros valores). */
function independentSecrets(): Record<string, string> {
  return {
    MOCK_PAYMENT_WEBHOOK_SECRET: secret(32),
    ORDER_ACCESS_SECRET: secret(32),
    MFA_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
    MONITORING_TOKEN: secret(32),
    SEED_DEMO_PASSWORD: secret(12),
  };
}

if (behindProxy && !production) {
  console.error("--behind-proxy só se usa com --production.");
  process.exit(1);
}

if (addMissing) {
  if (!existsSync(target)) {
    console.error(".env não existe — corra `npm run setup:env` sem argumentos.");
    process.exit(1);
  }
  const present = new Set(
    readFileSync(target, "utf8")
      .split("\n")
      .map((l) => KEY_LINE.exec(l.trim())?.[1])
      .filter(Boolean),
  );
  const generated = independentSecrets();
  const added: string[] = [];
  const manual: string[] = [];
  const out: string[] = [];
  for (const line of exampleLines) {
    const match = KEY_LINE.exec(line);
    if (!match || present.has(match[1])) continue;
    const [, key, value] = match;
    if (key in generated) {
      out.push(`${key}=${generated[key]}`);
      added.push(key);
    } else if (!value.includes("__")) {
      out.push(line);
      added.push(key);
    } else {
      manual.push(key);
    }
  }
  if (out.length > 0) appendFileSync(target, `\n# Acrescentado por setup:env --add-missing\n${out.join("\n")}\n`);
  console.log(added.length ? `Acrescentadas ao .env (valores não mostrados): ${added.join(", ")}` : "Nada a acrescentar.");
  if (manual.length) console.log(`Por definir à mão (dependem de outros valores): ${manual.join(", ")}`);
  process.exit(0);
}

if (existsSync(target)) {
  console.error(".env já existe — nada foi alterado. Use `--add-missing` para acrescentar variáveis novas.");
  process.exit(1);
}

const dbPassword = secret();
const redisPassword = secret();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const privPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const pubPem = publicKey.export({ format: "pem", type: "spki" }).toString();

const replacements: Record<string, string> = {
  ...independentSecrets(),
  POSTGRES_PASSWORD: dbPassword,
  REDIS_PASSWORD: redisPassword,
  TICKET_SIGNING_PRIVATE_KEY: Buffer.from(privPem).toString("base64"),
  TICKET_SIGNING_PUBLIC_KEY: Buffer.from(pubPem).toString("base64"),
};

const productionValues: Record<string, string> = production
  ? {
      NODE_ENV: "production",
      APP_URL: productionUrl(),
      TRUST_PROXY_HOPS: "1",
      POSTGRES_CREATE_TEST_DB: "false",
      ...(behindProxy ? { APP_HOST_PORT: "3100", PROXY_HOST_PORT: "3180" } : {}),
    }
  : {};
/** Só servem em desenvolvimento: num servidor não chegam a ser escritas. */
const DEVELOPMENT_ONLY = new Set(["DATABASE_URL_TEST", "SEED_DEMO_PASSWORD"]);

const out = exampleLines.flatMap((line) => {
  const match = KEY_LINE.exec(line);
  if (!match) return line;
  const [, key, value] = match;
  if (production && DEVELOPMENT_ONLY.has(key)) return [];
  if (key in productionValues) return `${key}=${productionValues[key]}`;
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
