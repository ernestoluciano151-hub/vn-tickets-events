import type { Prisma } from "@prisma/client";
import type { DbClient } from "./db";
import { OUTBOX_REQUEST_ID_FIELD } from "./outbox-publisher";
import { currentRequestId } from "./request-context";

function withRequestId(payload: Prisma.InputJsonValue): Prisma.InputJsonValue {
  const requestId = currentRequestId();
  if (!requestId || !payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  return { ...(payload as Prisma.InputJsonObject), [OUTBOX_REQUEST_ID_FIELD]: requestId };
}

export interface AuditInput {
  organizationId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Nunca incluir passwords, tokens, QR tokens ou dados de pagamento sensíveis. */
  metadata?: Prisma.InputJsonValue;
  /** Por omissão, o do contexto do pedido (quando existe). */
  requestId?: string | null;
}

export async function recordAudit(client: DbClient, input: AuditInput): Promise<void> {
  await client.auditLog.create({
    data: {
      organizationId: input.organizationId ?? null,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      metadata: input.metadata,
      requestId: input.requestId ?? currentRequestId() ?? null,
    },
  });
}

export async function enqueueOutbox(
  client: DbClient,
  input: { organizationId?: string | null; topic: string; payload: Prisma.InputJsonValue },
): Promise<void> {
  await client.outboxEvent.create({
    data: { organizationId: input.organizationId ?? null, topic: input.topic, payload: withRequestId(input.payload) },
  });
}
