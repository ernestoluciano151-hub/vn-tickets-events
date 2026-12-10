import type { CheckinResult, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { roleHasPermission } from "@/modules/identity/domain/permissions";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import { randomToken, sha256Hex } from "@/shared/infrastructure/crypto";
import { isUniqueViolation } from "@/shared/infrastructure/db";
import {
  clampScannedAt,
  OFFLINE_DELTA_OVERLAP_MS,
  OFFLINE_PAGE_SIZE,
  OFFLINE_SYNC_BATCH,
  OFFLINE_SYNC_GRACE_MS,
  OFFLINE_VALIDITY_AFTER_END_MS,
  type OfflineTicket,
} from "../domain/offline";
import { attributeScan } from "../domain/shift-pin";
import { openShift } from "./shift-pins";

/**
 * Check-in offline (ADR-0009): emparelhamento de terminais, lista offline e sincronização.
 * A credencial do dispositivo só dá acesso à lista do seu evento e ao envio de leituras;
 * cada pedido revalida dispositivo, operador e portaria.
 */

export const registerDeviceSchema = z.object({
  eventId: z.uuid(),
  gateId: z.uuid().optional(),
  name: z.string().trim().min(2, "Indique um nome com pelo menos 2 caracteres.").max(60),
});

export interface RegisteredDevice {
  credential: string;
  device: {
    id: string;
    name: string;
    expiresAt: string;
    eventId: string;
    eventTitle: string;
    gateId: string | null;
    gateName: string | null;
    userId: string;
    operatorName: string;
  };
}

/** Prepara um terminal para o modo offline. A credencial é devolvida uma única vez. */
export async function registerOfflineDevice(db: PrismaClient, ctx: AuthContext, raw: unknown): Promise<RegisteredDevice> {
  assertCan(ctx, "checkin.perform");
  const input = parseOrThrow(registerDeviceSchema, raw);

  const event = await db.event.findFirst({
    where: { id: input.eventId, organizationId: ctx.organizationId, status: "PUBLISHED" },
    select: { id: true, title: true, endsAt: true, gates: { where: { active: true }, select: { id: true, name: true } } },
  });
  if (!event) throw new AppError("NOT_FOUND", "Evento não encontrado ou não publicado.");

  const expiresAt = new Date(event.endsAt.getTime() + OFFLINE_VALIDITY_AFTER_END_MS);
  if (expiresAt.getTime() <= Date.now()) throw new AppError("CONFLICT", "O evento já terminou.");

  // Portaria atribuída é imposta; sem atribuição, a escolha tem de ser uma portaria ativa do evento.
  const gateId = ctx.assignedGateId ?? input.gateId ?? null;
  if (ctx.assignedGateId && input.gateId && input.gateId !== ctx.assignedGateId) {
    throw new AppError("FORBIDDEN", "Só pode preparar terminais para a portaria que lhe foi atribuída.");
  }
  const gate = gateId ? event.gates.find((g) => g.id === gateId) : null;
  if (gateId && !gate) throw new AppError("FORBIDDEN", "Portaria inativa ou de outro evento.");
  if (!gateId && event.gates.length > 0) throw new AppError("VALIDATION", "Escolha a portaria deste terminal.");

  const credential = randomToken(32);
  const device = await db.$transaction(async (tx) => {
    const created = await tx.device.create({
      data: {
        organizationId: ctx.organizationId,
        eventId: event.id,
        userId: ctx.userId,
        gateId,
        name: input.name,
        credentialHash: sha256Hex(credential),
        expiresAt,
      },
    });
    // Quem prepara o terminal fica como primeiro operador de turno (ADR-0013).
    await openShift(tx, { deviceId: created.id, organizationId: ctx.organizationId }, ctx.userId, "PAIRING", created.createdAt);
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "device.registered",
      entityType: "device",
      entityId: created.id,
      metadata: { eventId: event.id, gateId },
    });
    return created;
  });

  return {
    credential,
    device: {
      id: device.id,
      name: device.name,
      expiresAt: device.expiresAt.toISOString(),
      eventId: event.id,
      eventTitle: event.title,
      gateId,
      gateName: gate?.name ?? null,
      userId: ctx.userId,
      operatorName: ctx.userName,
    },
  };
}

export interface DeviceContext {
  deviceId: string;
  organizationId: string;
  eventId: string;
  gateId: string | null;
  /** Quem preparou o terminal (responsável pelo dispositivo). */
  userId: string;
  /** Operador de turno atual (ADR-0013); null = terminal bloqueado à espera de PIN. */
  activeUserId: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * Autentica um pedido de terminal. `purpose`:
 *  - "manifest": só enquanto a lista é válida (fim do evento + 12 h);
 *  - "sync": com margem adicional de 72 h para enviar leituras pendentes.
 */
export async function authenticateDevice(
  db: PrismaClient,
  credential: string | null,
  purpose: "manifest" | "sync",
): Promise<DeviceContext> {
  const unauthenticated = new AppError("UNAUTHENTICATED", "Terminal não autorizado. Prepare o modo offline novamente.");
  if (!credential || credential.length < 20 || credential.length > 128) throw unauthenticated;

  const device = await db.device.findUnique({
    where: { credentialHash: sha256Hex(credential) },
    include: { organization: { select: { status: true } } },
  });
  if (!device || device.revokedAt || device.organization.status === "SUSPENDED") throw unauthenticated;

  const now = Date.now();
  const limit = device.expiresAt.getTime() + (purpose === "sync" ? OFFLINE_SYNC_GRACE_MS : 0);
  if (limit <= now) throw unauthenticated;

  const membership = await db.membership.findUnique({
    where: { userId_organizationId: { userId: device.userId, organizationId: device.organizationId } },
    select: { role: true, suspendedAt: true, assignedGateId: true },
  });
  if (
    !membership ||
    membership.suspendedAt ||
    !roleHasPermission(membership.role, "checkin.perform") ||
    (membership.assignedGateId && membership.assignedGateId !== device.gateId)
  ) {
    throw unauthenticated;
  }

  if (!device.lastSeenAt || now - device.lastSeenAt.getTime() > 60_000) {
    await db.device.update({ where: { id: device.id }, data: { lastSeenAt: new Date(now) } });
  }

  return {
    deviceId: device.id,
    organizationId: device.organizationId,
    eventId: device.eventId,
    gateId: device.gateId,
    userId: device.userId,
    activeUserId: device.activeUserId,
    createdAt: device.createdAt,
    expiresAt: device.expiresAt,
  };
}

export const manifestQuerySchema = z.object({
  since: z.iso.datetime().optional(),
  cursor: z.uuid().optional(),
});

export interface ManifestPage {
  /** Marca d'água para a próxima atualização incremental (hora da BD − sobreposição). */
  watermark: string;
  items: OfflineTicket[];
  nextCursor: string | null;
}

/** Página da lista offline (completa, ou incremental com `since`). Ordenada por ID. */
export async function listOfflineTickets(db: PrismaClient, dev: DeviceContext, raw: unknown): Promise<ManifestPage> {
  const query = parseOrThrow(manifestQuerySchema, raw);
  const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const rows = await db.ticket.findMany({
    where: {
      organizationId: dev.organizationId,
      eventId: dev.eventId,
      ...(query.since ? { updatedAt: { gte: new Date(query.since) } } : {}),
      ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    },
    orderBy: { id: "asc" },
    take: OFFLINE_PAGE_SIZE + 1,
    select: { id: true, qrTokenHash: true, publicCode: true, holderName: true, status: true, batch: { select: { name: true } } },
  });
  const page = rows.slice(0, OFFLINE_PAGE_SIZE);
  return {
    watermark: new Date(now.getTime() - OFFLINE_DELTA_OVERLAP_MS).toISOString(),
    items: page.map((t) => ({
      id: t.id,
      q: t.qrTokenHash,
      c: sha256Hex(t.publicCode),
      n: t.holderName,
      b: t.batch.name,
      s: t.status,
    })),
    nextCursor: rows.length > OFFLINE_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}

const LOCAL_RESULTS = ["ACCEPTED", "DUPLICATE", "INVALID", "REFUNDED", "CANCELLED", "WRONG_EVENT"] as const;

export const syncSchema = z.object({
  scans: z
    .array(
      z.object({
        scanId: z.uuid(),
        ticketId: z.uuid().nullable(),
        localResult: z.enum(LOCAL_RESULTS),
        scannedAt: z.iso.datetime(),
        /** Operador de turno no terminal quando leu (ADR-0013). */
        operatorId: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(OFFLINE_SYNC_BATCH),
});

export interface SyncedScan {
  scanId: string;
  /** Decisão do servidor (autoritativa). */
  result: CheckinResult;
  /** Aceite no terminal mas recusado pelo servidor (ex.: dupla entrada entre portarias). */
  conflict: boolean;
  /** A leitura já tinha sido registada (reenvio ou caminho online). */
  replay: boolean;
}

/** Regista leituras feitas offline. Idempotente por scanId. */
export async function syncOfflineScans(
  db: PrismaClient,
  dev: DeviceContext,
  raw: unknown,
): Promise<{ results: SyncedScan[] }> {
  const { scans } = parseOrThrow(syncSchema, raw);
  const results: SyncedScan[] = [];
  const now = new Date();
  const shifts = await db.deviceShift.findMany({
    where: { deviceId: dev.deviceId },
    select: { userId: true, startedAt: true, endedAt: true },
  });

  for (const scan of scans) {
    const scannedAt = clampScannedAt(new Date(scan.scannedAt), dev.createdAt, now);
    const operatorUserId = attributeScan(shifts, scan.operatorId, scannedAt, dev.userId);
    try {
      results.push(await recordOfflineScan(db, dev, { ...scan, scannedAt, operatorUserId }));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Concorrência com outro envio do mesmo scanId: devolve o que ficou registado.
      const replay = await findReplay(db, dev.organizationId, scan.scanId);
      if (!replay) throw error;
      results.push({ scanId: scan.scanId, result: replay, conflict: scan.localResult === "ACCEPTED" && replay !== "ACCEPTED", replay: true });
    }
  }

  const accepted = results.filter((r) => !r.replay && r.result === "ACCEPTED").length;
  const conflicts = results.filter((r) => !r.replay && r.conflict).length;
  await db.$transaction(async (tx) => {
    await tx.device.update({ where: { id: dev.deviceId }, data: { lastSyncAt: now } });
    await recordAudit(tx, {
      organizationId: dev.organizationId,
      actorUserId: dev.activeUserId ?? dev.userId,
      action: "device.synced",
      entityType: "device",
      entityId: dev.deviceId,
      metadata: { scans: scans.length, accepted, conflicts },
    });
  });
  return { results };
}

async function findReplay(db: PrismaClient, organizationId: string, scanId: string): Promise<CheckinResult | null> {
  const existing = await db.checkinLog.findFirst({
    where: { organizationId, clientScanId: scanId },
    select: { result: true },
  });
  return existing?.result ?? null;
}

async function recordOfflineScan(
  db: PrismaClient,
  dev: DeviceContext,
  scan: {
    scanId: string;
    ticketId: string | null;
    localResult: (typeof LOCAL_RESULTS)[number];
    scannedAt: Date;
    operatorUserId: string;
  },
): Promise<SyncedScan> {
  const replay = await findReplay(db, dev.organizationId, scan.scanId);
  if (replay) {
    return { scanId: scan.scanId, result: replay, conflict: scan.localResult === "ACCEPTED" && replay !== "ACCEPTED", replay: true };
  }

  // Bilhete só conta se for do tenant e do evento do dispositivo.
  const ticket = scan.ticketId
    ? await db.ticket.findFirst({
        where: { id: scan.ticketId, organizationId: dev.organizationId, eventId: dev.eventId },
        select: { id: true },
      })
    : null;

  const base = {
    organizationId: dev.organizationId,
    eventId: dev.eventId,
    gateId: dev.gateId,
    operatorUserId: scan.operatorUserId,
    deviceId: dev.deviceId,
    source: "OFFLINE_PROVISIONAL" as const,
    clientScanId: scan.scanId,
    localResult: scan.localResult,
    scannedAt: scan.scannedAt,
    latencyMs: null,
  };

  // Recusas locais: nada mudou no recinto; regista-se para auditoria.
  if (scan.localResult !== "ACCEPTED") {
    await db.checkinLog.create({ data: { ...base, ticketId: ticket?.id ?? null, result: scan.localResult } });
    return { scanId: scan.scanId, result: scan.localResult, conflict: false, replay: false };
  }

  if (!ticket) {
    await db.checkinLog.create({ data: { ...base, ticketId: null, result: "INVALID" } });
    return { scanId: scan.scanId, result: "INVALID", conflict: true, replay: false };
  }

  // Mesma transição atómica do caminho online (ADR-0003).
  const result = await db.$transaction(async (tx): Promise<CheckinResult> => {
    const updated = await tx.$executeRaw`
      UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = ${scan.scannedAt}, updated_at = now()
       WHERE id = ${ticket.id}::uuid AND status = 'VALID'`;
    if (updated === 1) {
      await tx.checkinLog.create({ data: { ...base, ticketId: ticket.id, result: "ACCEPTED" } });
      await enqueueOutbox(tx, {
        organizationId: dev.organizationId,
        topic: "checkin.accepted",
        payload: { eventId: dev.eventId, ticketId: ticket.id, gateId: dev.gateId, offline: true },
      });
      return "ACCEPTED";
    }
    const current = await tx.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { status: true } });
    const refused: CheckinResult =
      current.status === "REFUNDED" ? "REFUNDED" : current.status === "CANCELLED" ? "CANCELLED" : "DUPLICATE";
    await tx.checkinLog.create({ data: { ...base, ticketId: ticket.id, result: refused } });
    await enqueueOutbox(tx, {
      organizationId: dev.organizationId,
      topic: "checkin.offline_conflict",
      payload: { eventId: dev.eventId, ticketId: ticket.id, gateId: dev.gateId },
    });
    return refused;
  });
  return { scanId: scan.scanId, result, conflict: result !== "ACCEPTED", replay: false };
}

/** O próprio terminal termina o modo offline (depois de sincronizar). */
export async function selfRevokeDevice(db: PrismaClient, dev: DeviceContext): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.device.updateMany({ where: { id: dev.deviceId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.deviceShift.updateMany({ where: { deviceId: dev.deviceId, endedAt: null }, data: { endedAt: new Date() } });
    await recordAudit(tx, {
      organizationId: dev.organizationId,
      actorUserId: dev.activeUserId ?? dev.userId,
      action: "device.revoked",
      entityType: "device",
      entityId: dev.deviceId,
      metadata: { by: "device" },
    });
  });
}

/** Revogação por um responsável (organizador ou chefe de portaria). */
export async function revokeDevice(db: PrismaClient, ctx: AuthContext, deviceId: string): Promise<void> {
  assertCan(ctx, "gate.manage");
  if (!z.uuid().safeParse(deviceId).success) throw new AppError("NOT_FOUND", "Terminal não encontrado.");
  await db.$transaction(async (tx) => {
    const device = await tx.device.findFirst({ where: { id: deviceId, organizationId: ctx.organizationId } });
    if (!device) throw new AppError("NOT_FOUND", "Terminal não encontrado.");
    if (ctx.assignedGateId && device.gateId !== ctx.assignedGateId) {
      throw new AppError("FORBIDDEN", "Só pode revogar terminais da sua portaria.");
    }
    if (device.revokedAt) return;
    const now = new Date();
    await tx.device.update({ where: { id: device.id }, data: { revokedAt: now } });
    await tx.deviceShift.updateMany({ where: { deviceId: device.id, endedAt: null }, data: { endedAt: now } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "device.revoked",
      entityType: "device",
      entityId: device.id,
      metadata: { by: "manager" },
    });
  });
}

export interface DeviceRow {
  id: string;
  name: string;
  eventTitle: string;
  gateName: string | null;
  operatorName: string;
  /** Operador de turno atual (ADR-0013); null = bloqueado à espera de PIN. */
  shiftOperatorName: string | null;
  createdAt: Date;
  expiresAt: Date;
  lastSeenAt: Date | null;
  lastSyncAt: Date | null;
  offlineScans: number;
  conflicts: number;
  state: "active" | "expired" | "revoked";
}

/** Terminais offline da organização (mais recentes primeiro). */
export async function listOfflineDevices(db: PrismaClient, ctx: AuthContext): Promise<DeviceRow[]> {
  assertCan(ctx, "gate.manage");
  const devices = await db.device.findMany({
    where: { organizationId: ctx.organizationId, ...(ctx.assignedGateId ? { gateId: ctx.assignedGateId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      event: { select: { title: true } },
      gate: { select: { name: true } },
      user: { select: { name: true } },
      activeUser: { select: { name: true } },
    },
  });
  const ids = devices.map((d) => d.id);
  const [scanCounts, conflictCounts] = ids.length
    ? await Promise.all([
        db.checkinLog.groupBy({ by: ["deviceId"], where: { deviceId: { in: ids } }, _count: { _all: true } }),
        db.checkinLog.groupBy({
          by: ["deviceId"],
          where: { deviceId: { in: ids }, localResult: "ACCEPTED", result: { not: "ACCEPTED" } },
          _count: { _all: true },
        }),
      ])
    : [[], []];
  const now = Date.now();
  return devices.map((d) => ({
    id: d.id,
    name: d.name,
    eventTitle: d.event.title,
    gateName: d.gate?.name ?? null,
    operatorName: d.user.name,
    shiftOperatorName: d.revokedAt ? null : (d.activeUser?.name ?? null),
    createdAt: d.createdAt,
    expiresAt: d.expiresAt,
    lastSeenAt: d.lastSeenAt,
    lastSyncAt: d.lastSyncAt,
    offlineScans: scanCounts.find((c) => c.deviceId === d.id)?._count._all ?? 0,
    conflicts: conflictCounts.find((c) => c.deviceId === d.id)?._count._all ?? 0,
    state: d.revokedAt ? "revoked" : d.expiresAt.getTime() <= now ? "expired" : "active",
  }));
}
