import "server-only";
import { headers } from "next/headers";
import { randomUUID } from "node:crypto";
import { currentRequestId, REQUEST_ID_PATTERN } from "./request-context";

/**
 * IP do cliente. Só confia em X-Forwarded-For quando TRUST_PROXY_HOPS > 0
 * (Nginx à frente). Caso contrário, devolve um marcador fixo.
 */
export function clientIpFrom(h: Headers): string {
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? "0");
  if (hops > 0) {
    const chain = (h.get("x-forwarded-for") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const ip = chain[chain.length - hops];
    if (ip) return ip;
    const realIp = h.get("x-real-ip");
    if (realIp) return realIp;
  }
  return "local";
}

/** ID de correlação: o do Nginx (`X-Request-Id`) quando válido; senão o do contexto ou um novo. */
export function requestIdFrom(h: Headers): string {
  const incoming = h.get("x-request-id");
  if (incoming && REQUEST_ID_PATTERN.test(incoming)) return incoming;
  return currentRequestId() ?? randomUUID();
}

export async function currentRequestMeta(): Promise<{ ip: string; requestId: string; userAgent: string | null }> {
  const h = await headers();
  return { ip: clientIpFrom(h), requestId: requestIdFrom(h), userAgent: h.get("user-agent") };
}
