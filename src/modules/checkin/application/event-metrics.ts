import type { OrderStatus, PrismaClient } from "@prisma/client";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { getEventForOrg } from "@/modules/events/application/events";

/** Métricas operacionais do evento (dashboard). Sempre filtradas pelo tenant. */
export async function getEventMetrics(db: PrismaClient, ctx: AuthContext, eventId: string) {
  assertCan(ctx, "dashboard.read");
  const event = await getEventForOrg(db, ctx, eventId);
  const scope = { eventId: event.id, organizationId: ctx.organizationId };

  // Pedidos com venda confirmada (incluindo os reembolsados total ou parcialmente).
  const confirmed = { ...scope, status: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as OrderStatus[] } };
  const [batches, issued, checkedIn, revenue, paidOrders, pendingOrders, gates, gateCounts, recent, rejected, offlineConflicts, refunded] =
    await Promise.all([
      db.ticketBatch.findMany({ where: scope, orderBy: { sortOrder: "asc" } }),
      db.ticket.count({ where: { ...scope, status: { in: ["VALID", "CHECKED_IN"] } } }),
      db.ticket.count({ where: { ...scope, status: "CHECKED_IN" } }),
      db.order.aggregate({ where: confirmed, _sum: { totalMinor: true } }),
      db.order.count({ where: { ...scope, status: { in: ["PAID", "PARTIALLY_REFUNDED"] } } }),
      db.order.count({ where: { ...scope, status: "PENDING_PAYMENT" } }),
      db.gate.findMany({ where: scope, orderBy: { createdAt: "asc" } }),
      db.checkinLog.groupBy({ by: ["gateId"], where: { ...scope, result: "ACCEPTED" }, _count: { _all: true } }),
      db.checkinLog.findMany({
        where: scope,
        orderBy: { createdAt: "desc" },
        take: 10,
        include: {
          ticket: { select: { publicCode: true, holderName: true, batch: { select: { name: true } } } },
          gate: { select: { name: true } },
        },
      }),
      db.checkinLog.count({ where: { ...scope, result: { not: "ACCEPTED" } } }),
      // Aceites offline no terminal mas recusadas pelo servidor na sincronização (ADR-0009).
      db.checkinLog.count({ where: { ...scope, localResult: "ACCEPTED", result: { not: "ACCEPTED" } } }),
      // Só reembolsos confirmados pelo processador (ADR-0014).
      db.refund.aggregate({ where: { ...scope, status: "SUCCEEDED" }, _sum: { amountMinor: true }, _count: { _all: true } }),
    ]);

  const latency = await db.$queryRaw<{ p50: number | null; p95: number | null }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95
      FROM checkin_logs
     WHERE event_id = ${event.id}::uuid AND organization_id = ${ctx.organizationId}::uuid
       AND latency_ms IS NOT NULL AND created_at > now() - interval '24 hours'`;

  return {
    event,
    batches,
    issued,
    checkedIn,
    /** Receita líquida: vendas confirmadas menos reembolsos confirmados. */
    revenueMinor: (revenue._sum.totalMinor ?? 0n) - (refunded._sum.amountMinor ?? 0n),
    refundedMinor: refunded._sum.amountMinor ?? 0n,
    refunds: refunded._count._all,
    paidOrders,
    pendingOrders,
    rejected,
    offlineConflicts,
    gates: gates.map((g) => ({
      ...g,
      accepted: gateCounts.find((c) => c.gateId === g.id)?._count._all ?? 0,
    })),
    acceptedWithoutGate: gateCounts.find((c) => c.gateId === null)?._count._all ?? 0,
    recent,
    latency: { p50: latency[0]?.p50 ?? null, p95: latency[0]?.p95 ?? null },
  };
}

export async function listAttendees(
  db: PrismaClient,
  ctx: AuthContext,
  eventId: string,
  opts: { page?: number; query?: string } = {},
) {
  assertCan(ctx, "attendee.read");
  const event = await getEventForOrg(db, ctx, eventId);
  const take = 25;
  const page = Math.max(1, Math.min(opts.page ?? 1, 10_000));
  const q = opts.query?.trim().slice(0, 80);
  const where = {
    eventId: event.id,
    organizationId: ctx.organizationId,
    ...(q
      ? {
          OR: [
            { holderName: { contains: q, mode: "insensitive" as const } },
            { holderEmail: { contains: q, mode: "insensitive" as const } },
            { publicCode: { contains: q.toUpperCase() } },
          ],
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    db.ticket.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip: (page - 1) * take,
      include: { batch: { select: { name: true } }, order: { select: { publicCode: true } } },
    }),
    db.ticket.count({ where }),
  ]);
  return { event, items, total, page, pages: Math.max(1, Math.ceil(total / take)) };
}
