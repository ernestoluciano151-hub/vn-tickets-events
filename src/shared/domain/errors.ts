/** Erros tipados da aplicação. Nunca expor stack traces nem detalhes internos ao cliente. */

export type ErrorCode =
  | "VALIDATION"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "SOLD_OUT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "INTEGRATION_DISABLED"
  | "INTERNAL";

const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SOLD_OUT: 409,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
  INTEGRATION_DISABLED: 503,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Readonly<Record<string, string>>;

  constructor(code: ErrorCode, message: string, details?: Record<string, string>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code];
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/** Mensagem segura para o utilizador final (sem detalhes internos). */
export function publicMessage(error: unknown): string {
  if (isAppError(error) && error.code !== "INTERNAL") return error.message;
  return "Ocorreu um erro inesperado. Tente novamente.";
}
