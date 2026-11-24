import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Carrega `.env` sem sobrescrever variáveis já definidas (sem dependências). */
export function loadDotEnv(): void {
  const file = resolve(import.meta.dirname, "../../.env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export function testDatabaseUrl(): string {
  loadDotEnv();
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST em falta — testes de integração não podem correr");
  if (!new URL(url).pathname.endsWith("_test")) {
    throw new Error("DATABASE_URL_TEST tem de apontar para uma base de dados *_test");
  }
  return url;
}
