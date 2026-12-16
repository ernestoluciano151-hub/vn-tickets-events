import "server-only";
import { getEnv } from "@/shared/infrastructure/env";
import type { EmailRenderDeps } from "../application/emails";

/** Dependências de geração dos emails na app (o worker lê-as de `process.env`). */
export function emailRenderDeps(): EmailRenderDeps {
  const env = getEnv();
  return { appUrl: env.APP_URL, linkSecret: env.ORDER_ACCESS_SECRET };
}
