import "server-only";
import { cookies } from "next/headers";
import { getEnv } from "@/shared/infrastructure/env";
import { currentRequestMeta } from "@/shared/infrastructure/request";
import type { BuyerOrigin } from "../application/hold-quota";
import { buyerSessionCookieName, readBuyerSession } from "../domain/buyer-session";

/** IP e sessão de compra do pedido atual (Server Actions da bilheteira). */
export async function currentBuyerOrigin(): Promise<BuyerOrigin> {
  const { ip } = await currentRequestMeta();
  const jar = await cookies();
  return { ip, sessionId: readBuyerSession(getEnv().ORDER_ACCESS_SECRET, jar.get(buyerSessionCookieName())?.value) };
}
