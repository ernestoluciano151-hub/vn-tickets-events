import type { z } from "zod";
import { AppError } from "@/shared/domain/errors";

export function zodDetails(error: z.ZodError): Record<string, string> {
  const details: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!details[key]) details[key] = issue.message;
  }
  return details;
}

/** Valida na fronteira e converte erros Zod em AppError("VALIDATION"). */
export function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new AppError("VALIDATION", "Verifique os campos assinalados.", zodDetails(parsed.error));
  }
  return parsed.data;
}
