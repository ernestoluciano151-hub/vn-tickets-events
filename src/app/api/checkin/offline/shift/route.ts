import { NextResponse } from "next/server";
import { authenticateDevice } from "@/modules/checkin/application/offline-devices";
import { currentShift, endShift, listShiftOperators, startShift } from "@/modules/checkin/application/shift-pins";
import { apiHandler } from "@/shared/application/http";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { bearerCredential, NO_STORE, readJson } from "../device-auth";

/** GET /api/checkin/offline/shift — turno atual e operadores com PIN válido para este terminal. */
export const GET = apiHandler("checkin.shift.state", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "manifest");
  await enforceRateLimit({ key: `device:shift-state:${dev.deviceId}`, limit: 60, windowSeconds: 60 });
  const [shift, operators] = await Promise.all([currentShift(db, dev), listShiftOperators(db, dev)]);
  return NextResponse.json({ shift, operators }, { headers: NO_STORE });
});

/** POST /api/checkin/offline/shift — abre o turno de um operador com o seu PIN. */
export const POST = apiHandler("checkin.shift.start", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "manifest");
  const shift = await startShift(db, dev, getEnv().MFA_ENCRYPTION_KEY, await readJson(request));
  return NextResponse.json({ shift }, { headers: NO_STORE });
});

/** DELETE /api/checkin/offline/shift — termina o turno; o terminal fica bloqueado. */
export const DELETE = apiHandler("checkin.shift.end", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "sync");
  await endShift(db, dev);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
