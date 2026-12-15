import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateDevice } from "@/modules/checkin/application/offline-devices";
import { requireShiftOperator } from "@/modules/checkin/application/shift-pins";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { getQrKeys } from "@/modules/ticketing/infrastructure/keys";
import { apiHandler, parseOrThrow } from "@/shared/application/http";
import { db } from "@/shared/infrastructure/db";
import { recordCheckinValidation } from "@/shared/infrastructure/metrics";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { bearerCredential, NO_STORE, readJson } from "../device-auth";

const bodySchema = z.object({
  input: z.string().trim().min(4).max(512),
  scanId: z.uuid().optional(),
});

/**
 * POST /api/checkin/offline/validate — validação online no terminal partilhado (ADR-0013).
 * Autenticada pela credencial do dispositivo e pelo turno aberto; evento e portaria são
 * sempre os do terminal, nunca os enviados pelo browser.
 */
export const POST = apiHandler("checkin.shift.validate", async (request) => {
  const started = performance.now();
  const dev = await authenticateDevice(db, bearerCredential(request), "manifest");
  const ctx = await requireShiftOperator(db, dev);
  await enforceRateLimit({ key: `checkin:device:${dev.deviceId}`, limit: 240, windowSeconds: 60 });
  const body = parseOrThrow(bodySchema, await readJson(request));
  const result = await validateTicket(
    db,
    ctx,
    { eventId: dev.eventId, gateId: dev.gateId ?? undefined, input: body.input, scanId: body.scanId },
    getQrKeys(),
    { deviceId: dev.deviceId },
  );
  recordCheckinValidation("shift", result.result, (performance.now() - started) / 1000);
  return NextResponse.json(result, {
    headers: { ...NO_STORE, "Server-Timing": `app;dur=${(performance.now() - started).toFixed(1)}` },
  });
});
