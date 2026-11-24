import { NextResponse } from "next/server";
import { db } from "@/shared/infrastructure/db";
import { getRedis } from "@/shared/infrastructure/redis";

async function check(fn: () => Promise<unknown>, timeoutMs = 1500): Promise<{ ok: boolean; ms: number }> {
  const started = performance.now();
  try {
    await Promise.race([fn(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs))]);
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - started) };
  }
}

/**
 * Readiness: PostgreSQL é obrigatório; Redis é degradável (rate limiting cai para memória).
 * Não expõe versões, hosts nem mensagens de erro.
 */
export async function GET() {
  const [database, redis] = await Promise.all([check(() => db.$queryRaw`SELECT 1`), check(() => getRedis().ping())]);
  const status = !database.ok ? "unavailable" : redis.ok ? "ok" : "degraded";
  return NextResponse.json(
    { status, checks: { database, redis } },
    { status: database.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
