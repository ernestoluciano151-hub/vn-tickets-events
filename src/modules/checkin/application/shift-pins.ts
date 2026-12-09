import { randomInt, randomUUID } from "node:crypto";
import type { MembershipRole, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { ROLE_LABELS, roleHasPermission } from "@/modules/identity/domain/permissions";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { recordAudit } from "@/shared/infrastructure/audit";
import { safeEqual } from "@/shared/infrastructure/crypto";
import { isUniqueViolation } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { keyedHash } from "@/shared/infrastructure/secret-box";
import { OFFLINE_VALIDITY_AFTER_END_MS } from "../domain/offline";
import {
  failedPinMessage,
  normalizeShiftPin,
  SHIFT_PIN_LENGTH,
  SHIFT_PIN_MAX_ATTEMPTS,
  type ShiftPinState,
  shiftPinState,
} from "../domain/shift-pin";
import type { DeviceContext } from "./offline-devices";

/**
 * PIN de turno (ADR-0013): troca rápida de operador num terminal partilhado.
 *  - O PIN é gerado no servidor (6 dígitos aleatórios), mostrado uma única vez e guardado
 *    só como HMAC com subchave própria — sem a chave do ambiente, a BD não permite testar PINs.
 *  - Um PIN pertence a um operador e a um evento; expira com o terminal (fim do evento + 12 h).
 *  - 5 tentativas erradas seguidas bloqueiam o PIN (contador atómico na BD); há ainda limite
 *    de tentativas por terminal.
 *  - Só serve num terminal preparado (credencial de dispositivo) do mesmo evento, e o operador
 *    tem de poder validar nessa portaria.
 */

const PIN_PURPOSE = "shift-pin";

function hashPin(pinKey: string, pinId: string, pin: string): string {
  return keyedHash(pinKey, PIN_PURPOSE, `${pinId}:${pin}`);
}

/** 6 dígitos com distribuição uniforme (CSPRNG). */
export function generateShiftPin(): string {
  return randomInt(0, 10 ** SHIFT_PIN_LENGTH).toString().padStart(SHIFT_PIN_LENGTH, "0");
}

/** O membro pode operar um terminal desta portaria? */
function canOperateGate(m: { role: MembershipRole; suspendedAt: Date | null; assignedGateId: string | null }, gateId: string | null) {
  return !m.suspendedAt && roleHasPermission(m.role, "checkin.perform") && (!m.assignedGateId || m.assignedGateId === gateId);
}

// ---------------------------------------------------------------------------------------------
// Gestão (backoffice): chefe de portaria ou organizador
// ---------------------------------------------------------------------------------------------

export const issueShiftPinSchema = z.object({
  eventId: z.uuid({ message: "Escolha o evento." }),
  userId: z.uuid({ message: "Escolha o operador." }),
});

export interface IssuedShiftPin {
  pinId: string;
  /** Mostrado uma única vez; nunca é guardado nem registado. */
  pin: string;
  operatorName: string;
  eventTitle: string;
  expiresAt: Date;
}

/** Gera (ou regenera) o PIN de turno de um operador para um evento. O anterior deixa de servir. */
export async function issueShiftPin(db: PrismaClient, ctx: AuthContext, pinKey: string, raw: unknown): Promise<IssuedShiftPin> {
  assertCan(ctx, "gate.manage");
  const input = parseOrThrow(issueShiftPinSchema, raw);

  const event = await db.event.findFirst({
    where: { id: input.eventId, organizationId: ctx.organizationId, status: "PUBLISHED" },
    select: { id: true, title: true, endsAt: true },
  });
  if (!event) throw new AppError("NOT_FOUND", "Evento não encontrado ou não publicado.");
  const expiresAt = new Date(event.endsAt.getTime() + OFFLINE_VALIDITY_AFTER_END_MS);
  if (expiresAt.getTime() <= Date.now()) throw new AppError("CONFLICT", "O evento já terminou.");

  const member = await db.membership.findUnique({
    where: { userId_organizationId: { userId: input.userId, organizationId: ctx.organizationId } },
    select: { role: true, suspendedAt: true, assignedGateId: true, user: { select: { name: true } } },
  });
  if (!member) throw new AppError("NOT_FOUND", "Operador não encontrado.");
  if (member.suspendedAt || !roleHasPermission(member.role, "checkin.perform")) {
    throw new AppError("VALIDATION", "Este membro não pode validar bilhetes.", { userId: "Este membro não pode validar bilhetes." });
  }
  // Chefe com portaria atribuída: só gere operadores da sua portaria.
  if (ctx.assignedGateId && member.assignedGateId !== ctx.assignedGateId) {
    throw new AppError("FORBIDDEN", "Só pode gerar PINs para operadores da sua portaria.");
  }

  const pin = generateShiftPin();
  const pinId = randomUUID();
  try {
    await db.$transaction(async (tx) => {
      const replaced = await tx.shiftPin.updateMany({
        where: { organizationId: ctx.organizationId, eventId: event.id, userId: input.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.shiftPin.create({
        data: {
          id: pinId,
          organizationId: ctx.organizationId,
          eventId: event.id,
          userId: input.userId,
          pinHash: hashPin(pinKey, pinId, pin),
          issuedByUserId: ctx.userId,
          expiresAt,
        },
      });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "shift_pin.issued",
        entityType: "shift_pin",
        entityId: pinId,
        metadata: { eventId: event.id, operatorUserId: input.userId, replacedPrevious: replaced.count > 0 },
      });
    });
  } catch (error) {
    // Duas gerações em simultâneo para o mesmo operador: o índice único parcial deixa passar uma.
    if (isUniqueViolation(error)) throw new AppError("CONFLICT", "Foi gerado outro PIN para este operador agora mesmo. Tente novamente.");
    throw error;
  }

  return { pinId, pin, operatorName: member.user.name, eventTitle: event.title, expiresAt };
}

/** Revoga um PIN e termina os turnos que esse operador tenha abertos em terminais do evento. */
export async function revokeShiftPin(db: PrismaClient, ctx: AuthContext, pinId: string): Promise<void> {
  assertCan(ctx, "gate.manage");
  if (!z.uuid().safeParse(pinId).success) throw new AppError("NOT_FOUND", "PIN não encontrado.");
  await db.$transaction(async (tx) => {
    const pin = await tx.shiftPin.findFirst({
      where: { id: pinId, organizationId: ctx.organizationId },
      select: { id: true, eventId: true, userId: true, revokedAt: true, user: { select: { memberships: { where: { organizationId: ctx.organizationId }, select: { assignedGateId: true } } } } },
    });
    if (!pin) throw new AppError("NOT_FOUND", "PIN não encontrado.");
    if (ctx.assignedGateId && pin.user.memberships[0]?.assignedGateId !== ctx.assignedGateId) {
      throw new AppError("FORBIDDEN", "Só pode revogar PINs de operadores da sua portaria.");
    }
    if (pin.revokedAt) return;
    const now = new Date();
    await tx.shiftPin.update({ where: { id: pin.id }, data: { revokedAt: now } });
    const ended = await endShiftsOf(tx, { organizationId: ctx.organizationId, eventId: pin.eventId, userId: pin.userId, now });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "shift_pin.revoked",
      entityType: "shift_pin",
      entityId: pin.id,
      metadata: { eventId: pin.eventId, operatorUserId: pin.userId, endedShifts: ended },
    });
  });
}

/** Fecha os turnos abertos por PIN de um operador nos terminais de um evento (o terminal fica bloqueado). */
async function endShiftsOf(
  tx: Prisma.TransactionClient,
  where: { organizationId: string; eventId: string; userId: string; now: Date },
): Promise<number> {
  const devices = await tx.device.findMany({
    where: { organizationId: where.organizationId, eventId: where.eventId, activeUserId: where.userId },
    select: { id: true },
  });
  if (devices.length === 0) return 0;
  const ids = devices.map((d) => d.id);
  await tx.deviceShift.updateMany({ where: { deviceId: { in: ids }, userId: where.userId, endedAt: null }, data: { endedAt: where.now } });
  await tx.device.updateMany({ where: { id: { in: ids }, activeUserId: where.userId }, data: { activeUserId: null, shiftStartedAt: null } });
  return ids.length;
}

export interface ShiftPinRow {
  id: string;
  eventId: string;
  eventTitle: string;
  operatorId: string;
  operatorName: string;
  issuedByName: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  failedAttempts: number;
  state: ShiftPinState;
}

/** PINs da organização (os da portaria do chefe, se tiver uma atribuída). Ativos primeiro. */
export async function listShiftPins(db: PrismaClient, ctx: AuthContext): Promise<ShiftPinRow[]> {
  assertCan(ctx, "gate.manage");
  const pins = await db.shiftPin.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(ctx.assignedGateId
        ? { user: { memberships: { some: { organizationId: ctx.organizationId, assignedGateId: ctx.assignedGateId } } } }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { event: { select: { title: true } }, user: { select: { name: true } }, issuedBy: { select: { name: true } } },
  });
  const now = new Date();
  const order: Record<ShiftPinState, number> = { active: 0, locked: 1, expired: 2, revoked: 3 };
  return pins
    .map((p) => ({
      id: p.id,
      eventId: p.eventId,
      eventTitle: p.event.title,
      operatorId: p.userId,
      operatorName: p.user.name,
      issuedByName: p.issuedBy.name,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      lastUsedAt: p.lastUsedAt,
      failedAttempts: p.failedAttempts,
      state: shiftPinState(p, now),
    }))
    .sort((a, b) => order[a.state] - order[b.state]);
}

// ---------------------------------------------------------------------------------------------
// Terminal partilhado (autenticado pela credencial do dispositivo)
// ---------------------------------------------------------------------------------------------

export interface ShiftOperator {
  userId: string;
  name: string;
  roleLabel: string;
  /** PIN bloqueado por tentativas erradas: tem de pedir um novo. */
  locked: boolean;
}

/** Operadores que podem abrir turno neste terminal: PIN do evento ainda válido e acesso à portaria. */
export async function listShiftOperators(db: PrismaClient, dev: DeviceContext): Promise<ShiftOperator[]> {
  const pins = await db.shiftPin.findMany({
    where: { organizationId: dev.organizationId, eventId: dev.eventId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: {
      userId: true,
      lockedAt: true,
      user: {
        select: {
          name: true,
          memberships: { where: { organizationId: dev.organizationId }, select: { role: true, suspendedAt: true, assignedGateId: true } },
        },
      },
    },
  });
  return pins
    .filter((p) => p.user.memberships[0] && canOperateGate(p.user.memberships[0], dev.gateId))
    .map((p) => ({ userId: p.userId, name: p.user.name, roleLabel: ROLE_LABELS[p.user.memberships[0].role], locked: !!p.lockedAt }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
}

export const startShiftSchema = z.object({
  userId: z.uuid({ message: "Escolha o operador." }),
  pin: z.string().max(20),
});

export interface ShiftInfo {
  userId: string;
  name: string;
  startedAt: string;
}

const INVALID_PIN = "PIN inválido ou expirado. Peça um PIN ao chefe de portaria.";

/** Abre o turno de um operador neste terminal, verificando o PIN. */
export async function startShift(db: PrismaClient, dev: DeviceContext, pinKey: string, raw: unknown): Promise<ShiftInfo> {
  const input = parseOrThrow(startShiftSchema, raw);
  const pin = normalizeShiftPin(input.pin);
  if (!pin) throw new AppError("VALIDATION", "O PIN tem 6 dígitos.", { pin: "O PIN tem 6 dígitos." });

  // Limite por terminal (além do bloqueio por PIN): trava a rotação de tentativas entre operadores.
  await enforceRateLimit(
    { key: `shift:device:${dev.deviceId}`, limit: 20, windowSeconds: 600 },
    { key: `shift:device-user:${dev.deviceId}:${input.userId}`, limit: 8, windowSeconds: 600 },
  );

  const record = await db.shiftPin.findFirst({
    where: { organizationId: dev.organizationId, eventId: dev.eventId, userId: input.userId, revokedAt: null },
    select: {
      id: true,
      pinHash: true,
      expiresAt: true,
      lockedAt: true,
      user: {
        select: {
          name: true,
          memberships: { where: { organizationId: dev.organizationId }, select: { role: true, suspendedAt: true, assignedGateId: true } },
        },
      },
    },
  });
  const membership = record?.user.memberships[0];
  if (!record || record.expiresAt.getTime() <= Date.now() || !membership || !canOperateGate(membership, dev.gateId)) {
    throw new AppError("VALIDATION", INVALID_PIN, { pin: INVALID_PIN });
  }
  if (record.lockedAt) throw new AppError("FORBIDDEN", failedPinMessage(SHIFT_PIN_MAX_ATTEMPTS));

  if (!safeEqual(hashPin(pinKey, record.id, pin), record.pinHash)) {
    await registerFailedAttempt(db, dev, record.id, input.userId);
  }

  const now = new Date();
  const opened = await db.$transaction(async (tx) => {
    // Consome o PIN só se continuar utilizável (corrida com bloqueio, revogação ou expiração).
    const used = await tx.shiftPin.updateMany({
      where: { id: record.id, revokedAt: null, lockedAt: null, expiresAt: { gt: now } },
      data: { failedAttempts: 0, lastUsedAt: now },
    });
    if (used.count === 0) throw new AppError("VALIDATION", INVALID_PIN, { pin: INVALID_PIN });
    const previous = await openShift(tx, dev, input.userId, "PIN", now);
    await recordAudit(tx, {
      organizationId: dev.organizationId,
      actorUserId: input.userId,
      action: "device.shift_started",
      entityType: "device",
      entityId: dev.deviceId,
      metadata: { method: "PIN", shiftPinId: record.id, previousOperatorUserId: previous },
    });
    return { userId: input.userId, name: record.user.name, startedAt: now.toISOString() };
  });
  return opened;
}

/** Conta a tentativa errada (atómico) e bloqueia ao chegar ao limite. Lança sempre. */
async function registerFailedAttempt(db: PrismaClient, dev: DeviceContext, pinId: string, userId: string): Promise<never> {
  const rows = await db.$queryRaw<{ failed_attempts: number }[]>`
    UPDATE shift_pins
       SET failed_attempts = failed_attempts + 1,
           locked_at = CASE WHEN failed_attempts + 1 >= ${SHIFT_PIN_MAX_ATTEMPTS} THEN now() ELSE NULL END
     WHERE id = ${pinId}::uuid AND revoked_at IS NULL AND locked_at IS NULL
     RETURNING failed_attempts`;
  const attempts = rows[0]?.failed_attempts ?? SHIFT_PIN_MAX_ATTEMPTS;
  const locked = attempts >= SHIFT_PIN_MAX_ATTEMPTS;
  if (rows.length > 0) {
    await recordAudit(db, {
      organizationId: dev.organizationId,
      actorUserId: null,
      action: locked ? "shift_pin.locked" : "shift_pin.failed",
      entityType: "shift_pin",
      entityId: pinId,
      metadata: { deviceId: dev.deviceId, operatorUserId: userId, failedAttempts: attempts },
    });
  }
  const message = failedPinMessage(attempts);
  throw new AppError(locked ? "FORBIDDEN" : "VALIDATION", message, { pin: message });
}

/**
 * Fecha o turno aberto do terminal e abre um novo. O `SELECT … FOR UPDATE` serializa trocas
 * concorrentes no mesmo terminal; o índice único parcial é a segunda barreira.
 * Devolve o operador anterior (ou null).
 */
export async function openShift(
  tx: Prisma.TransactionClient,
  dev: Pick<DeviceContext, "deviceId" | "organizationId">,
  userId: string,
  method: "PAIRING" | "PIN",
  now: Date,
): Promise<string | null> {
  const locked = await tx.$queryRaw<{ active_user_id: string | null }[]>`
    SELECT active_user_id FROM devices WHERE id = ${dev.deviceId}::uuid AND revoked_at IS NULL FOR UPDATE`;
  if (locked.length === 0) throw new AppError("UNAUTHENTICATED", "Terminal não autorizado. Prepare o modo offline novamente.");
  await tx.deviceShift.updateMany({ where: { deviceId: dev.deviceId, endedAt: null }, data: { endedAt: now } });
  await tx.deviceShift.create({ data: { organizationId: dev.organizationId, deviceId: dev.deviceId, userId, method, startedAt: now } });
  await tx.device.update({ where: { id: dev.deviceId }, data: { activeUserId: userId, shiftStartedAt: now } });
  return locked[0].active_user_id;
}

/** Termina o turno atual: o terminal fica bloqueado até alguém introduzir um PIN. */
export async function endShift(db: PrismaClient, dev: DeviceContext): Promise<void> {
  const now = new Date();
  await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ active_user_id: string | null }[]>`
      SELECT active_user_id FROM devices WHERE id = ${dev.deviceId}::uuid FOR UPDATE`;
    const previous = locked[0]?.active_user_id ?? null;
    if (!previous) return;
    await tx.deviceShift.updateMany({ where: { deviceId: dev.deviceId, endedAt: null }, data: { endedAt: now } });
    await tx.device.update({ where: { id: dev.deviceId }, data: { activeUserId: null, shiftStartedAt: null } });
    await recordAudit(tx, {
      organizationId: dev.organizationId,
      actorUserId: previous,
      action: "device.shift_ended",
      entityType: "device",
      entityId: dev.deviceId,
    });
  });
}

/**
 * Contexto de validação do operador de turno. Revalida o acesso em cada pedido: um operador
 * suspenso, sem permissão ou de outra portaria deixa de poder validar no terminal.
 * A portaria é sempre a do terminal.
 */
export async function requireShiftOperator(db: PrismaClient, dev: DeviceContext): Promise<AuthContext> {
  const noShift = new AppError("FORBIDDEN", "Terminal bloqueado. Introduza o seu PIN de turno.", { shift: "required" });
  if (!dev.activeUserId) throw noShift;
  const membership = await db.membership.findUnique({
    where: { userId_organizationId: { userId: dev.activeUserId, organizationId: dev.organizationId } },
    select: { role: true, suspendedAt: true, assignedGateId: true, user: { select: { name: true } } },
  });
  if (!membership || !canOperateGate(membership, dev.gateId)) throw noShift;
  return {
    userId: dev.activeUserId,
    userName: membership.user.name,
    userEmail: "",
    organizationId: dev.organizationId,
    organizationName: "",
    role: membership.role,
    assignedGateId: dev.gateId,
    sessionId: `device:${dev.deviceId}`,
  };
}

/** Turno aberto neste terminal (para o ecrã do terminal depois de recarregar). */
export async function currentShift(db: PrismaClient, dev: DeviceContext): Promise<ShiftInfo | null> {
  if (!dev.activeUserId) return null;
  const device = await db.device.findUnique({
    where: { id: dev.deviceId },
    select: { shiftStartedAt: true, activeUser: { select: { id: true, name: true } } },
  });
  if (!device?.activeUser || !device.shiftStartedAt) return null;
  return { userId: device.activeUser.id, name: device.activeUser.name, startedAt: device.shiftStartedAt.toISOString() };
}

export interface PinEligibleOperator {
  userId: string;
  name: string;
  roleLabel: string;
  gateName: string | null;
}

/** Membros a quem se pode gerar PIN (validam bilhetes, não suspensos; da portaria do chefe, se tiver). */
export async function listPinEligibleOperators(db: PrismaClient, ctx: AuthContext): Promise<PinEligibleOperator[]> {
  assertCan(ctx, "gate.manage");
  const members = await db.membership.findMany({
    where: {
      organizationId: ctx.organizationId,
      suspendedAt: null,
      role: { in: ["ORGANIZER", "GATE_CHIEF", "GATE_OPERATOR"] },
      ...(ctx.assignedGateId ? { assignedGateId: ctx.assignedGateId } : {}),
    },
    select: { userId: true, role: true, user: { select: { name: true } }, assignedGate: { select: { name: true } } },
  });
  return members
    .filter((m) => roleHasPermission(m.role, "checkin.perform"))
    .map((m) => ({ userId: m.userId, name: m.user.name, roleLabel: ROLE_LABELS[m.role], gateName: m.assignedGate?.name ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
}

/** Eventos publicados que ainda aceitam PINs (terminais válidos até ao fim + 12 h). */
export async function listPinEvents(db: PrismaClient, ctx: AuthContext): Promise<{ id: string; title: string }[]> {
  assertCan(ctx, "gate.manage");
  return db.event.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: "PUBLISHED",
      endsAt: { gt: new Date(Date.now() - OFFLINE_VALIDITY_AFTER_END_MS) },
      ...(ctx.assignedGateId ? { gates: { some: { id: ctx.assignedGateId } } } : {}),
    },
    orderBy: { startsAt: "asc" },
    select: { id: true, title: true },
    take: 50,
  });
}
