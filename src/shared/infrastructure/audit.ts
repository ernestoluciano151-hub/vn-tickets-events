import type { Prisma } from "@prisma/client";
import type { DbClient } from "./db";

export interface AuditInput {
  organizationId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Nunca incluir passwords, tokens, QR tokens ou dados de pagamento sensíveis. */
  metadata?: Prisma.InputJsonValue;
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
      requestId: input.requestId ?? null,
    },
  });
}

export async function enqueueOutbox(
  client: DbClient,
  input: { organizationId?: string | null; topic: string; payload: Prisma.InputJsonValue },
): Promise<void> {
  await client.outboxEvent.create({
    data: { organizationId: input.organizationId ?? null, topic: input.topic, payload: input.payload },
  });
}
