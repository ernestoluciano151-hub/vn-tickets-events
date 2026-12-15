import { NextResponse } from "next/server";
import { db } from "@/shared/infrastructure/db";
import { internalAccess } from "@/shared/infrastructure/internal-auth";
import { checkReadiness } from "@/shared/infrastructure/ops-status";
import { getRedis } from "@/shared/infrastructure/redis";

/**
 * Readiness (ADR-0015): PostgreSQL é obrigatório (503 sem ele); Redis, worker da outbox e atraso
 * da outbox só degradam (200 com `status: "degraded"`).
 *
 * Público: só `{ status }`. Com `Authorization: Bearer <MONITORING_TOKEN>`: detalhe por verificação
 * (tempos, idade do heartbeat do worker, eventos por publicar). Nunca versões, hosts nem erros.
 */
export async function GET(request: Request) {
  const report = await checkReadiness({ db, redis: getRedis() });
  const detailed = internalAccess(request.headers) === "granted";
  return NextResponse.json(detailed ? { status: report.status, checks: report.checks } : { status: report.status }, {
    status: report.httpStatus,
    headers: { "Cache-Control": "no-store" },
  });
}
