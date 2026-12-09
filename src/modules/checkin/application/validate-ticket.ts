import type { CheckinResult, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { looksLikeQrToken, type QrKeys, verifyQrToken } from "@/modules/ticketing/domain/qr-token";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { enqueueOutbox } from "@/shared/infrastructure/audit";
import { sha256Hex } from "@/shared/infrastructure/crypto";
import { isUniqueViolation } from "@/shared/infrastructure/db";

export const validateTicketSchema = z.object({
  eventId: z.uuid(),
  gateId: z.uuid().optional(),
  /** Token QR assinado ("VN1....") ou código público do bilhete ("TK-XXXX-XXXX"). */
  input: z.string().trim().min(4).max(512),
  /** Identificador gerado no terminal: torna reenvios idempotentes (ADR-0009). */
  scanId: z.uuid().optional(),
});

export interface CheckinResponse {
  result: CheckinResult;
  message: string;
  ticket?: {
    publicCode: string;
    holderName: string;
    batchName: string;
  };
  previousCheckin?: { at: string; gateName: string | null };
  latencyMs: number;
}

const MESSAGES: Record<CheckinResult, string> = {
  ACCEPTED: "Acesso autorizado — bilhete válido.",
  DUPLICATE: "Bilhete já utilizado.",
  INVALID: "Bilhete inválido ou não reconhecido.",
  REFUNDED: "Bilhete reembolsado — acesso recusado.",
  CANCELLED: "Bilhete cancelado — acesso recusado.",
  WRONG_EVENT: "Este bilhete pertence a outro evento.",
  GATE_NOT_AUTHORIZED: "Portaria inativa, de outro evento ou não atribuída a este operador.",
};

const PUBLIC_CODE = /^TK-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

/**
 * Validação de entrada. PostgreSQL é a fonte de verdade (ver ADR-0003):
 *  - UPDATE condicional `status = 'VALID'` dentro de transação → só um pedido concorrente vence;
 *  - índice único parcial em checkin_logs (um ACCEPTED por bilhete) como segunda barreira;
 *  - todas as tentativas (aceites e recusadas) ficam registadas em checkin_logs;
 *  - evento para o dashboard vai para a outbox na mesma transação (não se perde se o Redis falhar).
 */
export async function validateTicket(
  db: PrismaClient,
  ctx: AuthContext,
  raw: unknown,
  keys: QrKeys,
  /** Terminal partilhado (ADR-0013): a leitura fica associada ao dispositivo. */
  opts: { deviceId?: string } = {},
): Promise<CheckinResponse> {
  const started = performance.now();
  assertCan(ctx, "checkin.perform");
  const input = parseOrThrow(validateTicketSchema, raw);
  if (input.scanId) {
    const previous = await replayScan(db, ctx, input.scanId, started);
    if (previous) return previous;
  }
  try {
    return await validateOnce(db, ctx, input, keys, started, opts.deviceId ?? null);
  } catch (error) {
    // Pedido repetido em simultâneo com o mesmo scanId: devolve o que ficou registado.
    if (input.scanId && isUniqueViolation(error)) {
      const previous = await replayScan(db, ctx, input.scanId, started);
      if (previous) return previous;
    }
    throw error;
  }
}

/** Resposta para uma leitura já registada (reenvio após timeout ou sincronização offline). */
async function replayScan(db: PrismaClient, ctx: AuthContext, scanId: string, started: number): Promise<CheckinResponse | null> {
  const log = await db.checkinLog.findFirst({
    where: { organizationId: ctx.organizationId, clientScanId: scanId },
    include: { ticket: { select: { publicCode: true, holderName: true, batch: { select: { name: true } } } } },
  });
  if (!log) return null;
  return {
    result: log.result,
    message: MESSAGES[log.result],
    ...(log.ticket
      ? { ticket: { publicCode: log.ticket.publicCode, holderName: log.ticket.holderName, batchName: log.ticket.batch.name } }
      : {}),
    latencyMs: Math.round(performance.now() - started),
  };
}

async function validateOnce(
  db: PrismaClient,
  ctx: AuthContext,
  input: z.output<typeof validateTicketSchema>,
  keys: QrKeys,
  started: number,
  deviceId: string | null,
): Promise<CheckinResponse> {

  const event = await db.event.findFirst({
    where: { id: input.eventId, organizationId: ctx.organizationId },
    select: { id: true, status: true },
  });
  if (!event) throw new AppError("NOT_FOUND", "Evento não encontrado.");

  // Membros com portaria atribuída só validam nessa portaria (ver docs: equipa de portaria).
  const gateMismatch = !!(ctx.assignedGateId && input.gateId && input.gateId !== ctx.assignedGateId);
  const gateId = ctx.assignedGateId ?? input.gateId;
  let gate: { id: string; name: string } | null = null;
  if (gateId && !gateMismatch) {
    gate = await db.gate.findFirst({
      where: { id: gateId, eventId: event.id, organizationId: ctx.organizationId, active: true },
      select: { id: true, name: true },
    });
  }

  const log = async (result: CheckinResult, ticketId: string | null): Promise<CheckinResponse> => {
    const latencyMs = Math.round(performance.now() - started);
    await db.checkinLog.create({
      data: {
        organizationId: ctx.organizationId,
        eventId: event.id,
        ticketId,
        gateId: gate?.id ?? null,
        operatorUserId: ctx.userId,
        deviceId,
        result,
        latencyMs,
        clientScanId: input.scanId ?? null,
      },
    });
    return { result, message: MESSAGES[result], latencyMs };
  };

  if (gateId && !gate) return log("GATE_NOT_AUTHORIZED", null);

  // 1. Resolver identidade do bilhete (assinatura obrigatória para QR).
  let ticketId: string | null = null;
  let tokenHash: string | null = null;
  const value = input.input;
  if (looksLikeQrToken(value)) {
    const payload = verifyQrToken(keys, value);
    if (!payload) return log("INVALID", null);
    if (payload.e !== event.id) return log("WRONG_EVENT", null);
    ticketId = payload.t;
    tokenHash = sha256Hex(value);
  } else {
    const code = value.toUpperCase();
    if (!PUBLIC_CODE.test(code)) return log("INVALID", null);
    const found = await db.ticket.findFirst({
      where: { publicCode: code, organizationId: ctx.organizationId },
      select: { id: true },
    });
    if (!found) return log("INVALID", null);
    ticketId = found.id;
  }

  // 2. Estado autoritativo (sempre filtrado pelo tenant).
  const ticket = await db.ticket.findFirst({
    where: { id: ticketId, organizationId: ctx.organizationId },
    include: { batch: { select: { name: true } } },
  });
  if (!ticket) return log("INVALID", null);
  if (tokenHash && ticket.qrTokenHash !== tokenHash) return log("INVALID", ticket.id); // QR revogado/rodado
  if (ticket.eventId !== event.id) return log("WRONG_EVENT", ticket.id);

  const ticketInfo = { publicCode: ticket.publicCode, holderName: ticket.holderName, batchName: ticket.batch.name };

  // 3. Transição atómica VALID → CHECKED_IN.
  const outcome = await db.$transaction(async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = now(), updated_at = now()
       WHERE id = ${ticket.id}::uuid AND status = 'VALID'`;
    const latencyMs = Math.round(performance.now() - started);
    if (updated === 1) {
      await tx.checkinLog.create({
        data: {
          organizationId: ctx.organizationId,
          eventId: event.id,
          ticketId: ticket.id,
          gateId: gate?.id ?? null,
          operatorUserId: ctx.userId,
          deviceId,
          result: "ACCEPTED",
          latencyMs,
          clientScanId: input.scanId ?? null,
        },
      });
      await enqueueOutbox(tx, {
        organizationId: ctx.organizationId,
        topic: "checkin.accepted",
        payload: { eventId: event.id, ticketId: ticket.id, gateId: gate?.id ?? null },
      });
      return { result: "ACCEPTED" as const, latencyMs };
    }
    const current = await tx.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { status: true } });
    const result: CheckinResult =
      current.status === "REFUNDED" ? "REFUNDED" : current.status === "CANCELLED" ? "CANCELLED" : "DUPLICATE";
    await tx.checkinLog.create({
      data: {
        organizationId: ctx.organizationId,
        eventId: event.id,
        ticketId: ticket.id,
        gateId: gate?.id ?? null,
        operatorUserId: ctx.userId,
        deviceId,
        result,
        latencyMs,
        clientScanId: input.scanId ?? null,
      },
    });
    return { result, latencyMs };
  });

  const response: CheckinResponse = {
    result: outcome.result,
    message: MESSAGES[outcome.result],
    ticket: ticketInfo,
    latencyMs: outcome.latencyMs,
  };
  if (outcome.result === "DUPLICATE") {
    const previous = await db.checkinLog.findFirst({
      where: { ticketId: ticket.id, result: "ACCEPTED" },
      include: { gate: { select: { name: true } } },
    });
    if (previous) response.previousCheckin = { at: previous.createdAt.toISOString(), gateName: previous.gate?.name ?? null };
  }
  return response;
}
