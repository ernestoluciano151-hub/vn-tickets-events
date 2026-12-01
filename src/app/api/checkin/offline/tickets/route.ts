import { NextResponse } from "next/server";
import { authenticateDevice, listOfflineTickets } from "@/modules/checkin/application/offline-devices";
import { apiHandler } from "@/shared/application/http";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { bearerCredential, NO_STORE } from "../device-auth";

/** GET /api/checkin/offline/tickets?since=&cursor= — lista offline do evento do terminal. */
export const GET = apiHandler("checkin.offline.tickets", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "manifest");
  await enforceRateLimit({ key: `device:manifest:${dev.deviceId}`, limit: 120, windowSeconds: 60 });
  const params = new URL(request.url).searchParams;
  const page = await listOfflineTickets(db, dev, {
    since: params.get("since") ?? undefined,
    cursor: params.get("cursor") ?? undefined,
  });
  return NextResponse.json(page, { headers: NO_STORE });
});
