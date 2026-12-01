import { NextResponse } from "next/server";
import { authenticateDevice, syncOfflineScans } from "@/modules/checkin/application/offline-devices";
import { apiHandler } from "@/shared/application/http";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { bearerCredential, NO_STORE, readJson } from "../device-auth";

/** POST /api/checkin/offline/sync — envia leituras feitas offline (idempotente por scanId). */
export const POST = apiHandler("checkin.offline.sync", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "sync");
  await enforceRateLimit({ key: `device:sync:${dev.deviceId}`, limit: 60, windowSeconds: 60 });
  const result = await syncOfflineScans(db, dev, await readJson(request));
  return NextResponse.json(result, { headers: NO_STORE });
});
