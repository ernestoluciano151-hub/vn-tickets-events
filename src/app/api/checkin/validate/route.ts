import { NextResponse } from "next/server";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { getAuthContext } from "@/modules/identity/infrastructure/next-session";
import { getQrKeys } from "@/modules/ticketing/infrastructure/keys";
import { apiHandler } from "@/shared/application/http";
import { AppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";
import { recordCheckinValidation } from "@/shared/infrastructure/metrics";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";

/**
 * POST /api/checkin/validate — validação de bilhete (sessão de operador obrigatória).
 * Proteções: sessão HttpOnly, verificação de origem (CSRF), RBAC, rate limiting por operador.
 * Header `Server-Timing` expõe a latência medida no servidor.
 */
export const POST = apiHandler("checkin.validate", async (request) => {
  const started = performance.now();
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host && new URL(origin).host !== host) {
    throw new AppError("FORBIDDEN", "Origem não autorizada.");
  }
  const ctx = await getAuthContext();
  if (!ctx) throw new AppError("UNAUTHENTICATED", "Sessão expirada. Inicie sessão novamente.");
  await enforceRateLimit({ key: `checkin:user:${ctx.userId}`, limit: 240, windowSeconds: 60 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new AppError("VALIDATION", "Corpo do pedido inválido.");
  }
  const result = await validateTicket(db, ctx, body, getQrKeys());
  recordCheckinValidation("online", result.result, (performance.now() - started) / 1000);
  return NextResponse.json(result, {
    headers: {
      "Cache-Control": "no-store",
      "Server-Timing": `app;dur=${(performance.now() - started).toFixed(1)}`,
    },
  });
});
