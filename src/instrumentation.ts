import type { Instrumentation } from "next";

/**
 * Observabilidade do servidor Next.js (ADR-0015).
 * - `register`: arranca a medição do event loop logo no arranque do processo.
 * - `onRequestError`: conta e regista em JSON os erros não tratados de páginas, server actions e
 *   rotas (as rotas com `apiHandler` tratam os seus erros e contam-nos em `vn_http_requests_total`).
 *   Só no runtime Node.js; não regista a mensagem do erro (pode conter dados), apenas o `digest`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { collectProcessMetrics } = await import("@/shared/infrastructure/metrics");
  collectProcessMetrics();
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ getMetrics }, { logger }, { REQUEST_ID_PATTERN }] = await Promise.all([
    import("@/shared/infrastructure/metrics"),
    import("@/shared/infrastructure/logger"),
    import("@/shared/infrastructure/request-context"),
  ]);
  const routeType = ["render", "route", "action", "proxy"].includes(context.routeType) ? context.routeType : "other";
  getMetrics().unhandledErrors.inc({ route_type: routeType });
  const header = request.headers["x-request-id"];
  const requestId = typeof header === "string" && REQUEST_ID_PATTERN.test(header) ? header : undefined;
  const digest =
    typeof error === "object" && error !== null && "digest" in error ? String((error as { digest: unknown }).digest) : undefined;
  logger.error("request.unhandled_error", {
    requestId,
    method: request.method,
    routePath: context.routePath,
    routeType,
    errorName: error instanceof Error ? error.name : typeof error,
    digest,
  });
};
