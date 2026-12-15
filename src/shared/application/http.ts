import "server-only";
import { NextResponse } from "next/server";
import { AppError, isAppError } from "@/shared/domain/errors";
import { logger } from "@/shared/infrastructure/logger";
import { getMetrics } from "@/shared/infrastructure/metrics";
import { requestIdFrom } from "@/shared/infrastructure/request";
import { runWithRequestContext } from "@/shared/infrastructure/request-context";

export { parseOrThrow, zodDetails } from "./validation";

/** Envelope de erro consistente para APIs. Nunca inclui stack traces. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, string> };
  requestId: string;
}

type Handler<C> = (request: Request, context: C, meta: { requestId: string }) => Promise<Response>;

/** Wrapper para route handlers: request ID, mapeamento de erros, logging e métricas (ADR-0015). */
export function apiHandler<C>(name: string, handler: Handler<C>) {
  return async (request: Request, context: C): Promise<Response> => {
    const requestId = requestIdFrom(request.headers);
    // O contexto leva o requestId a todos os logs e à outbox (e daí ao worker).
    return runWithRequestContext({ requestId }, async () => {
      const started = performance.now();
      let status = 500;
      try {
        const response = await handler(request, context, { requestId });
        response.headers.set("x-request-id", requestId);
        status = response.status;
        return response;
      } catch (error) {
        const appError = isAppError(error) ? error : new AppError("INTERNAL", "Erro interno");
        if (!isAppError(error)) {
          logger.error(`${name}.unhandled`, { error });
        } else if (appError.httpStatus >= 500) {
          logger.warn(`${name}.failed`, { code: appError.code });
        }
        const body: ApiErrorBody = {
          error: { code: appError.code, message: appError.message, details: appError.details },
          requestId,
        };
        status = appError.httpStatus;
        return NextResponse.json(body, { status, headers: { "x-request-id": requestId } });
      } finally {
        const seconds = (performance.now() - started) / 1000;
        recordHttpRequest(name, request.method, status, seconds);
        logger.debug(`${name}.done`, { status, ms: Math.round(seconds * 1000) });
      }
    });
  };
}

function recordHttpRequest(route: string, method: string, status: number, seconds: number): void {
  try {
    const metrics = getMetrics();
    metrics.httpRequests.inc({ route, method, status: String(status) });
    metrics.httpDuration.observe({ route }, seconds);
  } catch {
    /* métricas são best-effort */
  }
}

/** Serializa bigint como string para JSON. */
export function jsonSafe<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
