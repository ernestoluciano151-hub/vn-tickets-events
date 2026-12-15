import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Acesso de monitorização interna (Prometheus, sondas na VPS) — ADR-0015.
 *
 * `MONITORING_TOKEN` (≥ 32 caracteres) autoriza `Authorization: Bearer <token>`.
 * Sem token configurado, os endpoints internos ficam desligados (404) e a readiness só
 * devolve o estado agregado. O Nginx bloqueia `/api/internal/` ao público como segunda barreira.
 */
export type InternalAccess = "granted" | "denied" | "disabled";

const MIN_TOKEN_LENGTH = 32;

function configuredToken(): string | null {
  const token = process.env.MONITORING_TOKEN;
  return token && token.length >= MIN_TOKEN_LENGTH ? token : null;
}

/** Comparação em tempo constante (sobre digests, para não revelar o comprimento). */
function safeEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a).digest();
  const db = createHash("sha256").update(b).digest();
  return timingSafeEqual(da, db);
}

export function internalAccess(headers: Headers): InternalAccess {
  const expected = configuredToken();
  if (!expected) return "disabled";
  const auth = headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!match) return "denied";
  return safeEqual(match[1], expected) ? "granted" : "denied";
}
