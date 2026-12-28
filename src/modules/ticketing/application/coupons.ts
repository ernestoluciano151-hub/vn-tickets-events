import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { getEventForOrg } from "@/modules/events/application/events";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { MoneyError, parseMajorToMinor } from "@/shared/domain/money";
import { zonedLocalToUtc } from "@/shared/domain/time";
import { recordAudit } from "@/shared/infrastructure/audit";
import { type DbClient, type Tx, isUniqueViolation } from "@/shared/infrastructure/db";
import { type CouponTerms, type CouponType, normalizeCouponCode, parsePercentToBasisPoints } from "../domain/coupons";

/* ------------------------------------------------------------------ checkout */

export interface ResolvedCoupon extends CouponTerms {
  id: string;
  code: string;
}

const COUPON_FIELD = "couponCode";

function couponError(message: string, code: "VALIDATION" | "CONFLICT" = "VALIDATION"): AppError {
  return new AppError(code, message, { [COUPON_FIELD]: message });
}

const UNKNOWN_COUPON = "Código de cupão inválido.";

/** O código não existe (ou está desativado): é o único resultado que conta como tentativa de adivinhar. */
export function isUnknownCouponError(error: unknown): boolean {
  return error instanceof AppError && error.details?.[COUPON_FIELD] === UNKNOWN_COUPON;
}

/**
 * Valida um cupão para um evento (sem reservar). Usado na pré-visualização e antes da transação
 * do checkout; a reserva atómica (`reserveCouponUse`) volta a verificar tudo dentro da transação.
 */
export async function resolveCoupon(db: DbClient, eventId: string, rawCode: string, now: Date): Promise<ResolvedCoupon> {
  const code = normalizeCouponCode(rawCode);
  if (!code) throw couponError(UNKNOWN_COUPON);
  const coupon = await db.discountCoupon.findUnique({
    where: { eventId_code: { eventId, code } },
    include: { batches: { select: { batchId: true } } },
  });
  // Cupão inexistente ou desativado: a mesma mensagem, para não revelar códigos que existem.
  if (!coupon || !coupon.active) throw couponError(UNKNOWN_COUPON);
  if (coupon.expiresAt && coupon.expiresAt <= now) throw couponError("Este cupão expirou.");
  if (coupon.timesRedeemed >= coupon.maxRedemptions) {
    throw couponError("Este cupão já atingiu o limite de utilizações.", "CONFLICT");
  }
  return {
    id: coupon.id,
    code: coupon.code,
    type: coupon.type,
    value: coupon.value,
    batchIds: coupon.batches.map((b) => b.batchId),
  };
}

/** Reserva uma utilização dentro da transação do checkout (UPDATE condicional: nunca passa o limite). */
export async function reserveCouponUse(tx: Tx, couponId: string, now: Date): Promise<void> {
  const updated = await tx.$executeRaw`
    UPDATE discount_coupons
       SET times_redeemed = times_redeemed + 1, updated_at = now()
     WHERE id = ${couponId}::uuid
       AND active
       AND (expires_at IS NULL OR expires_at > ${now})
       AND times_redeemed < max_redemptions`;
  if (updated !== 1) throw couponError("Este cupão já não está disponível.", "CONFLICT");
}

/** Devolve a utilização de um pedido que expirou ou foi cancelado. */
export async function releaseCouponUse(tx: Tx, couponId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE discount_coupons SET times_redeemed = times_redeemed - 1, updated_at = now()
     WHERE id = ${couponId}::uuid AND times_redeemed > 0`;
}

/**
 * Pagamento confirmado depois de a reserva expirar: volta a contar a utilização se houver margem.
 * Devolve false se o limite já foi atingido entretanto (o preço pago mantém-se; fica auditado).
 */
export async function reclaimCouponUse(tx: Tx, couponId: string): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE discount_coupons SET times_redeemed = times_redeemed + 1, updated_at = now()
     WHERE id = ${couponId}::uuid AND times_redeemed < max_redemptions`;
  return updated === 1;
}

/** Pré-visualização pública: termos do cupão para o resumo da compra (o servidor recalcula no checkout). */
export async function previewCoupon(db: PrismaClient, eventSlug: string, rawCode: string, now = new Date()) {
  const event = await db.event.findFirst({ where: { slug: eventSlug, status: "PUBLISHED" }, select: { id: true } });
  if (!event) throw new AppError("NOT_FOUND", "Evento indisponível para venda.");
  const c = await resolveCoupon(db, event.id, rawCode, now);
  return { code: c.code, type: c.type, value: c.value, batchIds: c.batchIds };
}

/* ---------------------------------------------------------------- backoffice */

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Data/hora inválida");
const optionalLocal = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined)
  .pipe(localDateTime.optional());

export const createCouponSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{3,30}$/, "Use 3 a 30 letras, números ou hífen."),
  description: z.string().trim().max(80).optional().transform((v) => v || undefined),
  type: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
  value: z.string().trim().min(1, "Indique o valor do desconto"),
  maxRedemptions: z.coerce.number().int("Indique um número inteiro").min(1, "Mínimo: 1").max(1_000_000),
  expiresAtLocal: optionalLocal,
  batchIds: z.array(z.uuid()).max(100).default([]),
});
export type CreateCouponInput = z.input<typeof createCouponSchema>;

export const updateCouponSchema = z.object({
  maxRedemptions: z.coerce.number().int("Indique um número inteiro").min(1, "Mínimo: 1").max(1_000_000),
  expiresAtLocal: optionalLocal,
});

function parseCouponValue(type: CouponType, raw: string, currency: "EUR" | "AOA"): bigint {
  if (type === "PERCENTAGE") {
    const bp = parsePercentToBasisPoints(raw);
    if (bp === null) throw new AppError("VALIDATION", "Percentagem inválida.", { value: "Entre 0,01 e 99,99 (%)" });
    return bp;
  }
  try {
    const minor = parseMajorToMinor(raw, currency);
    if (minor <= 0n) throw new MoneyError("O valor tem de ser superior a zero");
    return minor;
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError("VALIDATION", error.message, { value: error.message });
    throw error;
  }
}

function parseExpiry(local: string | undefined, timezone: string, now: Date): Date | null {
  if (!local) return null;
  const at = zonedLocalToUtc(local, timezone);
  if (at <= now) throw new AppError("VALIDATION", "A validade tem de ser no futuro.", { expiresAtLocal: "Tem de ser no futuro" });
  return at;
}

function assertEventOpen(status: string) {
  if (status === "CANCELLED" || status === "ENDED") {
    throw new AppError("CONFLICT", "Não é possível gerir cupões de um evento cancelado ou terminado.");
  }
}

export async function createCoupon(db: PrismaClient, ctx: AuthContext, eventId: string, raw: unknown, now = new Date()) {
  assertCan(ctx, "batch.write");
  const input = parseOrThrow(createCouponSchema, raw);
  const event = await getEventForOrg(db, ctx, eventId);
  assertEventOpen(event.status);
  const value = parseCouponValue(input.type, input.value, event.currency);
  const expiresAt = parseExpiry(input.expiresAtLocal, event.timezone, now);

  const batchIds = [...new Set(input.batchIds)];
  if (batchIds.length > 0) {
    const found = await db.ticketBatch.count({ where: { id: { in: batchIds }, eventId: event.id } });
    if (found !== batchIds.length) throw new AppError("VALIDATION", "Lote inválido para este evento.", { batchIds: "Lote inválido" });
  }

  const duplicate = () =>
    new AppError("CONFLICT", "Já existe um cupão com este código neste evento.", { code: "Código já usado neste evento" });
  // Verificação prévia para o caso comum; o índice único continua a decidir sob concorrência.
  if (await db.discountCoupon.findUnique({ where: { eventId_code: { eventId: event.id, code: input.code } }, select: { id: true } })) {
    throw duplicate();
  }

  try {
    return await db.$transaction(async (tx) => {
      const coupon = await tx.discountCoupon.create({
        data: {
          organizationId: ctx.organizationId,
          eventId: event.id,
          code: input.code,
          description: input.description,
          type: input.type,
          value,
          maxRedemptions: input.maxRedemptions,
          expiresAt,
          batches: { create: batchIds.map((batchId) => ({ batchId })) },
        },
      });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "coupon.created",
        entityType: "DiscountCoupon",
        entityId: coupon.id,
        metadata: {
          eventId: event.id,
          code: coupon.code,
          type: coupon.type,
          value: value.toString(),
          maxRedemptions: coupon.maxRedemptions,
          batches: batchIds.length,
        },
      });
      return coupon;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate();
    throw error;
  }
}

async function getCouponForOrg(db: DbClient, ctx: AuthContext, couponId: string) {
  if (!z.uuid().safeParse(couponId).success) throw new AppError("NOT_FOUND", "Cupão não encontrado.");
  const coupon = await db.discountCoupon.findFirst({
    where: { id: couponId, organizationId: ctx.organizationId },
    include: { event: { select: { id: true, status: true, timezone: true } } },
  });
  if (!coupon) throw new AppError("NOT_FOUND", "Cupão não encontrado.");
  return coupon;
}

/** Limite e validade podem mudar; tipo, valor e lotes não (pedidos pendentes foram calculados com eles). */
export async function updateCoupon(db: PrismaClient, ctx: AuthContext, couponId: string, raw: unknown, now = new Date()) {
  assertCan(ctx, "batch.write");
  const input = parseOrThrow(updateCouponSchema, raw);
  const coupon = await getCouponForOrg(db, ctx, couponId);
  assertEventOpen(coupon.event.status);
  const expiresAt = parseExpiry(input.expiresAtLocal, coupon.event.timezone, now);

  return db.$transaction(async (tx) => {
    // Condicional: o novo limite não pode ficar abaixo das utilizações já contadas (mesmo sob concorrência).
    const updated = await tx.$executeRaw`
      UPDATE discount_coupons
         SET max_redemptions = ${input.maxRedemptions}, expires_at = ${expiresAt}, updated_at = now()
       WHERE id = ${coupon.id}::uuid AND times_redeemed <= ${input.maxRedemptions}`;
    if (updated !== 1) {
      throw new AppError("CONFLICT", "O limite não pode ser inferior às utilizações já registadas.", {
        maxRedemptions: "Inferior às utilizações já registadas",
      });
    }
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "coupon.updated",
      entityType: "DiscountCoupon",
      entityId: coupon.id,
      metadata: {
        code: coupon.code,
        maxRedemptions: { from: coupon.maxRedemptions, to: input.maxRedemptions },
        expiresAt: { from: coupon.expiresAt?.toISOString() ?? null, to: expiresAt?.toISOString() ?? null },
      },
    });
  });
}

export async function setCouponActive(db: PrismaClient, ctx: AuthContext, couponId: string, active: boolean) {
  assertCan(ctx, "batch.write");
  const coupon = await getCouponForOrg(db, ctx, couponId);
  if (active) assertEventOpen(coupon.event.status);
  if (coupon.active === active) return;
  await db.$transaction(async (tx) => {
    await tx.discountCoupon.update({ where: { id: coupon.id }, data: { active } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: active ? "coupon.activated" : "coupon.deactivated",
      entityType: "DiscountCoupon",
      entityId: coupon.id,
      metadata: { code: coupon.code },
    });
  });
}

export interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  type: CouponType;
  value: bigint;
  maxRedemptions: number;
  timesRedeemed: number;
  expiresAt: Date | null;
  active: boolean;
  createdAt: Date;
  batchNames: string[];
  paidOrders: number;
  pendingOrders: number;
  discountGrantedMinor: bigint;
}

/** Cupões do evento com utilização (pedidos pagos/pendentes) e desconto concedido em pedidos pagos. */
export async function listCouponsForEvent(db: PrismaClient, ctx: AuthContext, eventId: string): Promise<CouponRow[]> {
  const event = await getEventForOrg(db, ctx, eventId);
  const coupons = await db.discountCoupon.findMany({
    where: { eventId: event.id, organizationId: ctx.organizationId },
    include: { batches: { include: { batch: { select: { name: true, sortOrder: true } } } } },
    orderBy: { createdAt: "desc" },
  });
  if (coupons.length === 0) return [];
  const stats = await db.order.groupBy({
    by: ["couponId", "status"],
    where: { eventId: event.id, couponId: { in: coupons.map((c) => c.id) }, status: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "PENDING_PAYMENT"] } },
    _count: { _all: true },
    _sum: { discountMinor: true },
  });
  return coupons.map((c) => {
    // Pedidos reembolsados continuam a contar: a utilização do cupão não é devolvida (ADR-0014).
    const paidRows = stats.filter((s) => s.couponId === c.id && s.status !== "PENDING_PAYMENT");
    const paid = {
      _count: { _all: paidRows.reduce((a, s) => a + s._count._all, 0) },
      _sum: { discountMinor: paidRows.reduce((a, s) => a + (s._sum.discountMinor ?? 0n), 0n) },
    };
    const pending = stats.find((s) => s.couponId === c.id && s.status === "PENDING_PAYMENT");
    return {
      id: c.id,
      code: c.code,
      description: c.description,
      type: c.type,
      value: c.value,
      maxRedemptions: c.maxRedemptions,
      timesRedeemed: c.timesRedeemed,
      expiresAt: c.expiresAt,
      active: c.active,
      createdAt: c.createdAt,
      batchNames: c.batches.sort((a, b) => a.batch.sortOrder - b.batch.sortOrder).map((b) => b.batch.name),
      paidOrders: paid?._count._all ?? 0,
      pendingOrders: pending?._count._all ?? 0,
      discountGrantedMinor: paid?._sum.discountMinor ?? 0n,
    };
  });
}
