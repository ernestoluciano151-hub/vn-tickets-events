import "server-only";
import { headers } from "next/headers";
import { randomUUID } from "node:crypto";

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

export function requestIdFrom(h: Headers): string {
  const incoming = h.get("x-request-id");
  return incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
}

export async function currentRequestMeta(): Promise<{ ip: string; requestId: string; userAgent: string | null }> {
  const h = await headers();
  return { ip: clientIpFrom(h), requestId: requestIdFrom(h), userAgent: h.get("user-agent") };
}
