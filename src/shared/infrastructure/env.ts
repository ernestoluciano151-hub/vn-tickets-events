import "server-only";
import { z } from "zod";

/**
 * Validação centralizada das variáveis de ambiente (lazy: não falha no `next build`).
 * Nunca registar os valores — apenas os nomes das variáveis em falta.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  TICKET_SIGNING_PRIVATE_KEY: z.string().min(40),
  TICKET_SIGNING_PUBLIC_KEY: z.string().min(40),
  ORDER_ACCESS_SECRET: z.string().min(32),
  MFA_ENCRYPTION_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "32 bytes em base64url"),
  PAYMENTS_MODE: z.enum(["mock", "sandbox", "live"]).default("mock"),
  PAYMENTS_LIVE_APPROVED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  MOCK_PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
  CHECKOUT_RESERVATION_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  // Token Bearer da monitorização interna (métricas e readiness detalhada — ADR-0015). Opcional.
  MONITORING_TOKEN: z.string().min(32).optional(),
  // Emails transacionais (ADR-0018): só existe o envio simulado; `live` deixa a fila por enviar.
  EMAIL_MODE: z.enum(["mock", "live"]).default("mock"),
});

export type ServerEnv = z.infer<typeof schema>;

let cached: ServerEnv | undefined;

export function getEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))];
    throw new Error(`Configuração de ambiente inválida ou em falta: ${names.join(", ")}`);
  }
  if (parsed.data.PAYMENTS_MODE === "live" && !parsed.data.PAYMENTS_LIVE_APPROVED) {
    throw new Error("PAYMENTS_MODE=live está bloqueado até PAYMENTS_LIVE_APPROVED=true (aprovação explícita).");
  }
  if (parsed.data.PAYMENTS_MODE === "mock" && parsed.data.NODE_ENV === "production") {
    // Permitido para ambientes de demonstração, mas sinalizado de forma explícita.
    console.warn(JSON.stringify({ level: "warn", msg: "PAYMENTS_MODE=mock em NODE_ENV=production" }));
  }
  cached = parsed.data;
  return cached;
}

/** Apenas para testes. */
export function resetEnvCache(): void {
  cached = undefined;
}
