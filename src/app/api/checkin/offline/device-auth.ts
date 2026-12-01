import "server-only";
import { AppError } from "@/shared/domain/errors";

/** Extrai a credencial do terminal do header `Authorization: Bearer …`. */
export function bearerCredential(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice(7).trim() || null;
}

/** Pedidos autenticados por cookie têm de vir da própria origem (CSRF). */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host && new URL(origin).host !== host) {
    throw new AppError("FORBIDDEN", "Origem não autorizada.");
  }
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError("VALIDATION", "Corpo do pedido inválido.");
  }
}

export const NO_STORE = { "Cache-Control": "no-store" } as const;
