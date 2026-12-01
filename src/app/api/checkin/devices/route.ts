import { NextResponse } from "next/server";
import { registerOfflineDevice } from "@/modules/checkin/application/offline-devices";
import { getAuthContext } from "@/modules/identity/infrastructure/next-session";
import { apiHandler } from "@/shared/application/http";
import { AppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { assertSameOrigin, readJson } from "../offline/device-auth";

/**
 * POST /api/checkin/devices — prepara este terminal para o modo offline (ADR-0009).
 * Exige sessão de operador; devolve a credencial do dispositivo UMA vez.
 */
export const POST = apiHandler("checkin.device.register", async (request) => {
  assertSameOrigin(request);
  const ctx = await getAuthContext();
  if (!ctx) throw new AppError("UNAUTHENTICATED", "Sessão expirada. Inicie sessão novamente.");
  await enforceRateLimit({ key: `device:register:${ctx.userId}`, limit: 10, windowSeconds: 3600 });
  const result = await registerOfflineDevice(db, ctx, await readJson(request));
  return NextResponse.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
});
