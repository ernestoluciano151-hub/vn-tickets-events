import { NextResponse } from "next/server";
import { authenticateDevice, selfRevokeDevice } from "@/modules/checkin/application/offline-devices";
import { apiHandler } from "@/shared/application/http";
import { db } from "@/shared/infrastructure/db";
import { bearerCredential, NO_STORE } from "../device-auth";

/** DELETE /api/checkin/offline/device — o terminal termina o seu modo offline. */
export const DELETE = apiHandler("checkin.offline.revoke", async (request) => {
  const dev = await authenticateDevice(db, bearerCredential(request), "sync");
  await selfRevokeDevice(db, dev);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
