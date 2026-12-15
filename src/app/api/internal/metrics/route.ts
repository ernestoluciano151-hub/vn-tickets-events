import { NextResponse } from "next/server";
import { db } from "@/shared/infrastructure/db";
import { internalAccess } from "@/shared/infrastructure/internal-auth";
import { renderOperationalMetrics } from "@/shared/infrastructure/metrics-exposition";
import { PROMETHEUS_CONTENT_TYPE } from "@/shared/infrastructure/metrics";
import { getRedis } from "@/shared/infrastructure/redis";

/**
 * GET /api/internal/metrics — métricas Prometheus (ADR-0015). Não é público:
 * - sem `MONITORING_TOKEN` configurado → 404 (endpoint desligado);
 * - token em falta ou errado → 401;
 * - o Nginx recusa `/api/internal/` vindo de fora; o Prometheus raspa pela rede Docker interna.
 */
export async function GET(request: Request) {
  const access = internalAccess(request.headers);
  if (access === "disabled") return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (access === "denied") {
    return new NextResponse(null, {
      status: 401,
      headers: { "Cache-Control": "no-store", "WWW-Authenticate": 'Bearer realm="metrics"' },
    });
  }
  const body = await renderOperationalMetrics({ db, redis: getRedis() });
  return new NextResponse(body, { headers: { "Content-Type": PROMETHEUS_CONTENT_TYPE, "Cache-Control": "no-store" } });
}
