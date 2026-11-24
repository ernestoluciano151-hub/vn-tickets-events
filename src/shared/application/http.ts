import "server-only";
import { NextResponse } from "next/server";
import { AppError, isAppError } from "@/shared/domain/errors";
import { logger } from "@/shared/infrastructure/logger";
import { requestIdFrom } from "@/shared/infrastructure/request";

export { parseOrThrow, zodDetails } from "./validation";

/** Envelope de erro consistente para APIs. Nunca inclui stack traces. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, string> };
  requestId: string;
}

type Handler<C> = (request: Request, context: C, meta: { requestId: string }) => Promise<Response>;

/** Wrapper para route handlers: request ID, mapeamento de erros e logging. */
export function apiHandler<C>(name: string, handler: Handler<C>) {
  return async (request: Request, context: C): Promise<Response> => {
    const requestId = requestIdFrom(request.headers);
    const started = performance.now();
    try {
      const response = await handler(request, context, { requestId });
      response.headers.set("x-request-id", requestId);
      return response;
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("INTERNAL", "Erro interno");
      if (!isAppError(error)) {
        logger.error(`${name}.unhandled`, { requestId, error });
      } else if (appError.httpStatus >= 500) {
        logger.warn(`${name}.failed`, { requestId, code: appError.code });
      }
      const body: ApiErrorBody = {
        error: { code: appError.code, message: appError.message, details: appError.details },
        requestId,
      };
      return NextResponse.json(body, { status: appError.httpStatus, headers: { "x-request-id": requestId } });
    } finally {
      logger.debug(`${name}.done`, { requestId, ms: Math.round(performance.now() - started) });
    }
  };
}

/** Serializa bigint como string para JSON. */
export function jsonSafe<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
