/**
 * Logger estruturado (JSON por linha) com redação de segredos e PII.
 * Não depende de bibliotecas externas para manter o arranque leve.
 *
 * Cada linha leva `ts`, `level`, `msg`, `service` (app/worker) e, dentro de um pedido,
 * o `requestId` do contexto (ADR-0015) — pronta para um agregador ler do stdout.
 */
import { currentRequestId } from "./request-context";

type Level = "debug" | "info" | "warn" | "error";
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|session|iban|card|cvv|pin|qr|signature|private/i;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[profundidade]";
  if (typeof value === "string") return value.replace(EMAIL, "$1***@$2");
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message, depth + 1) };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function currentLevel(): Level {
  const l = process.env.LOG_LEVEL as Level | undefined;
  return l && l in LEVELS ? l : "info";
}

let service = process.env.LOG_SERVICE ?? "app";

/** Identifica o processo nas linhas de log (ex.: `worker`). */
export function setLogService(name: string): void {
  service = name;
}

function write(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (LEVELS[level] < LEVELS[currentLevel()]) return;
  const requestId = currentRequestId();
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    service,
    ...(requestId ? { requestId } : {}),
    ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
  });
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (msg: string, fields?: Record<string, unknown>) => write("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => write("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => write("error", msg, fields),
};

export const __test__ = { redact };
