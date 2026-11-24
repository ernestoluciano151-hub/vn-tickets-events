import { NextResponse } from "next/server";

/** Liveness: o processo responde. Sem dependências nem informação sensível. */
export function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
