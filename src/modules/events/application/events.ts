import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { assertCanPublishEvent, entitlementsFor } from "@/modules/subscriptions/application/subscriptions";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { parseMajorToMinor, MoneyError } from "@/shared/domain/money";
import { isSupportedTimezone, zonedLocalToUtc } from "@/shared/domain/time";
import { recordAudit } from "@/shared/infrastructure/audit";
import { publicCode, slugify } from "@/shared/infrastructure/crypto";
import type { DbClient } from "@/shared/infrastructure/db";

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Data/hora inválida");

export const createEventSchema = z
  .object({
    title: z.string().trim().min(3, "Título demasiado curto").max(140),
    description: z.string().trim().max(5000).optional().transform((v) => v || undefined),
    venueName: z.string().trim().min(2, "Indique o local").max(140),
    venueAddress: z.string().trim().max(240).optional().transform((v) => v || undefined),
    city: z.string().trim().min(2, "Indique a cidade").max(80),
    country: z.enum(["AO", "PT"]),
    timezone: z.string().refine(isSupportedTimezone, "Fuso horário não suportado"),
    startsAtLocal: localDateTime,
    endsAtLocal: localDateTime,
    capacity: z.coerce.number().int("Capacidade inválida").min(1, "Capacidade mínima: 1").max(500_000),
    currency: z.enum(["EUR", "AOA"]),
  })
  .transform((v, ctx) => {
    const startsAt = zonedLocalToUtc(v.startsAtLocal, v.timezone);
    const endsAt = zonedLocalToUtc(v.endsAtLocal, v.timezone);
    if (endsAt <= startsAt) {
      ctx.addIssue({ code: "custom", path: ["endsAtLocal"], message: "O fim tem de ser posterior ao início" });
      return z.NEVER;
    }
    return { ...v, startsAt, endsAt };
  });
export type CreateEventInput = z.input<typeof createEventSchema>;

export const createBatchSchema = z
  .object({
    name: z.string().trim().min(2, "Nome demasiado curto").max(80),
    description: z.string().trim().max(500).optional().transform((v) => v || undefined),
    price: z.string().trim().min(1, "Indique o preço"),
    quantityTotal: z.coerce.number().int().min(1, "Quantidade mínima: 1").max(500_000),
    maxPerOrder: z.coerce.number().int().min(1).max(50).default(10),
  });
export type CreateBatchInput = z.input<typeof createBatchSchema>;

/** Garante que o evento pertence à organização do contexto (anti-IDOR). */
export async function getEventForOrg(db: DbClient, ctx: AuthContext, eventId: string) {
  if (!z.uuid().safeParse(eventId).success) throw new AppError("NOT_FOUND", "Evento não encontrado.");
  const event = await db.event.findFirst({ where: { id: eventId, organizationId: ctx.organizationId } });
  if (!event) throw new AppError("NOT_FOUND", "Evento não encontrado.");
  return event;
}

export async function listEventsForOrg(db: DbClient, ctx: AuthContext, opts: { take?: number; skip?: number } = {}) {
  assertCan(ctx, "event.read");
  const take = Math.min(opts.take ?? 20, 100);
  const [items, total] = await Promise.all([
    db.event.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { startsAt: "desc" },
      take,
      skip: opts.skip ?? 0,
      include: { batches: { select: { quantityTotal: true, quantitySold: true } } },
    }),
    db.event.count({ where: { organizationId: ctx.organizationId } }),
  ]);
  return { items, total, take };
}

export async function createEvent(db: PrismaClient, ctx: AuthContext, raw: unknown) {
  assertCan(ctx, "event.write");
  const input = parseOrThrow(createEventSchema, raw);
  const slug = `${slugify(input.title) || "evento"}-${publicCode("x", 1, 5).slice(2).toLowerCase()}`;
  return db.$transaction(async (tx) => {
    const event = await tx.event.create({
      data: {
        organizationId: ctx.organizationId,
        slug,
        title: input.title,
        description: input.description,
        venueName: input.venueName,
        venueAddress: input.venueAddress,
        city: input.city,
        country: input.country,
        timezone: input.timezone,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        capacity: input.capacity,
        currency: input.currency,
        status: "DRAFT",
      },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "event.created",
      entityType: "Event",
      entityId: event.id,
    });
    return event;
  });
}

/**
 * Cria um lote. Bloqueia a linha do evento (FOR UPDATE) para garantir que a soma das
 * quantidades dos lotes não excede a capacidade do evento sob concorrência.
 */
export async function createBatch(db: PrismaClient, ctx: AuthContext, eventId: string, raw: unknown) {
  assertCan(ctx, "batch.write");
  const input = parseOrThrow(createBatchSchema, raw);
  const event = await getEventForOrg(db, ctx, eventId);
  if (event.status === "CANCELLED" || event.status === "ENDED") {
    throw new AppError("CONFLICT", "Não é possível adicionar lotes a um evento cancelado ou terminado.");
  }
  let priceMinor: bigint;
  try {
    priceMinor = parseMajorToMinor(input.price, event.currency);
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError("VALIDATION", error.message, { price: error.message });
    throw error;
  }
  if (priceMinor <= 0n) {
    // Bilhetes gratuitos exigem um fluxo sem pagamento — ainda não implementado.
    throw new AppError("VALIDATION", "O preço tem de ser superior a zero.", { price: "Preço tem de ser > 0" });
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM events WHERE id = ${event.id}::uuid FOR UPDATE`;
    const agg = await tx.ticketBatch.aggregate({
      where: { eventId: event.id, status: { not: "CLOSED" } },
      _sum: { quantityTotal: true },
      _max: { sortOrder: true },
    });
    const allocated = agg._sum.quantityTotal ?? 0;
    if (allocated + input.quantityTotal > event.capacity) {
      throw new AppError(
        "VALIDATION",
        `A soma dos lotes (${allocated + input.quantityTotal}) excede a capacidade do evento (${event.capacity}).`,
        { quantityTotal: `Disponível para alocar: ${Math.max(event.capacity - allocated, 0)}` },
      );
    }
    const batch = await tx.ticketBatch.create({
      data: {
        organizationId: ctx.organizationId,
        eventId: event.id,
        name: input.name,
        description: input.description,
        currency: event.currency,
        priceMinor,
        quantityTotal: input.quantityTotal,
        maxPerOrder: input.maxPerOrder,
        sortOrder: (agg._max.sortOrder ?? 0) + 1,
        status: "DRAFT",
      },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "batch.created",
      entityType: "TicketBatch",
      entityId: batch.id,
      metadata: { eventId: event.id, priceMinor: priceMinor.toString(), currency: event.currency },
    });
    return batch;
  });
}

const BATCH_TRANSITIONS: Record<string, readonly string[]> = {
  DRAFT: ["ON_SALE", "CLOSED"],
  ON_SALE: ["PAUSED", "CLOSED"],
  PAUSED: ["ON_SALE", "CLOSED"],
  CLOSED: [],
};

export function canTransitionBatch(from: string, to: string): boolean {
  return BATCH_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function setBatchStatus(
  db: PrismaClient,
  ctx: AuthContext,
  batchId: string,
  to: "ON_SALE" | "PAUSED" | "CLOSED",
) {
  assertCan(ctx, "batch.write");
  if (!z.uuid().safeParse(batchId).success) throw new AppError("NOT_FOUND", "Lote não encontrado.");
  const batch = await db.ticketBatch.findFirst({ where: { id: batchId, organizationId: ctx.organizationId } });
  if (!batch) throw new AppError("NOT_FOUND", "Lote não encontrado.");
  if (!canTransitionBatch(batch.status, to)) {
    throw new AppError("CONFLICT", `Transição de estado inválida: ${batch.status} → ${to}.`);
  }
  return db.$transaction(async (tx) => {
    const { count } = await tx.ticketBatch.updateMany({
      where: { id: batch.id, status: batch.status },
      data: { status: to },
    });
    if (count !== 1) throw new AppError("CONFLICT", "O lote foi alterado entretanto. Atualize a página.");
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "batch.status_changed",
      entityType: "TicketBatch",
      entityId: batch.id,
      metadata: { from: batch.status, to },
    });
  });
}

export async function publishEvent(db: PrismaClient, ctx: AuthContext, eventId: string) {
  assertCan(ctx, "event.write");
  const event = await getEventForOrg(db, ctx, eventId);
  if (event.status !== "DRAFT") throw new AppError("CONFLICT", "Só eventos em rascunho podem ser publicados.");
  const onSale = await db.ticketBatch.count({ where: { eventId: event.id, status: "ON_SALE" } });
  if (onSale === 0) throw new AppError("VALIDATION", "Coloque pelo menos um lote à venda antes de publicar.");
  if (event.endsAt <= new Date()) throw new AppError("VALIDATION", "Não é possível publicar um evento que já terminou.");
  await db.$transaction(async (tx) => {
    // Plano em vigor e limite de eventos em simultâneo (ADR-0017); o lock serializa publicações concorrentes.
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organizationId}::uuid FOR UPDATE`;
    await assertCanPublishEvent(tx, ctx.organizationId);
    const { count } = await tx.event.updateMany({
      where: { id: event.id, status: "DRAFT" },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    if (count !== 1) throw new AppError("CONFLICT", "O evento foi alterado entretanto.");
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "event.published",
      entityType: "Event",
      entityId: event.id,
    });
  });
}

export async function createGate(db: PrismaClient, ctx: AuthContext, eventId: string, rawName: unknown) {
  assertCan(ctx, "gate.manage");
  const name = parseOrThrow(z.string().trim().min(2, "Nome demasiado curto").max(80), rawName);
  const event = await getEventForOrg(db, ctx, eventId);
  try {
    return await db.gate.create({ data: { organizationId: ctx.organizationId, eventId: event.id, name } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError("CONFLICT", "Já existe uma portaria com esse nome neste evento.");
    }
    throw error;
  }
}

/** Eventos publicados para o portal público (sem dados internos). */
export async function listPublishedEvents(db: DbClient, take = 24) {
  const events = await db.event.findMany({
    where: { status: "PUBLISHED", endsAt: { gt: new Date() } },
    orderBy: { startsAt: "asc" },
    take: Math.min(take, 50),
    select: {
      id: true,
      slug: true,
      title: true,
      venueName: true,
      city: true,
      country: true,
      timezone: true,
      startsAt: true,
      endsAt: true,
      currency: true,
      organizationId: true,
      organization: { select: { name: true } },
      batches: {
        where: { status: "ON_SALE" },
        select: { priceMinor: true, quantityTotal: true, quantitySold: true, quantityReserved: true },
      },
    },
  });
  // Só eventos de organizações com plano em vigor (ADR-0017): as outras têm o checkout fechado.
  const plans = await entitlementsFor(db, [...new Set(events.map((e) => e.organizationId))]);
  return events.filter((e) => plans.get(e.organizationId)?.canSell);
}

export async function getPublishedEventBySlug(db: DbClient, slug: string) {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  return db.event.findFirst({
    where: { slug, status: "PUBLISHED" },
    include: {
      organization: { select: { name: true } },
      batches: { where: { status: { in: ["ON_SALE", "PAUSED"] } }, orderBy: { sortOrder: "asc" } },
    },
  });
}
