import { generateKeyPairSync, randomUUID } from "node:crypto";
import { PrismaClient, type MembershipRole } from "@prisma/client";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import { type QrKeys, signQrToken } from "@/modules/ticketing/domain/qr-token";
import { MockPaymentGateway, buildMockWebhook } from "@/modules/payments/infrastructure/mock-gateway";
import { startCheckout } from "@/modules/ticketing/application/checkout";
import { processPaymentWebhook } from "@/modules/payments/application/process-webhook";

export const db = new PrismaClient();

export const WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef0123456789";
export const ORDER_SECRET = "test-order-secret-0123456789abcdef0123456789ab";
export const gateway = new MockPaymentGateway(WEBHOOK_SECRET);

const pair = generateKeyPairSync("ed25519");
export const qrKeys: QrKeys = { privateKey: pair.privateKey, publicKey: pair.publicKey };
export const signer = (p: Parameters<typeof signQrToken>[1]) => signQrToken(qrKeys, p);

/** Limpa todas as tabelas da BD de testes (TRUNCATE não dispara o trigger do ledger). */
export async function resetDb(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!new URL(url).pathname.endsWith("_test")) throw new Error("Recusado: não é uma BD de testes");
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
}

let counter = 0;

export async function createOrgWithUser(role: MembershipRole = "ORGANIZER", orgName = "Org Teste"): Promise<AuthContext> {
  counter++;
  const org = await db.organization.create({
    data: {
      name: `${orgName} ${counter}`,
      slug: `org-${counter}-${randomUUID().slice(0, 8)}`,
      country: "PT",
      baseCurrency: "EUR",
      trialEndsAt: new Date(Date.now() + 30 * 86400_000),
    },
  });
  const user = await db.user.create({
    data: { email: `user${counter}-${randomUUID().slice(0, 6)}@exemplo.test`, name: `Utilizador ${counter}`, passwordHash: "x" },
  });
  await db.membership.create({ data: { userId: user.id, organizationId: org.id, role } });
  return {
    userId: user.id,
    userName: user.name,
    userEmail: user.email,
    organizationId: org.id,
    organizationName: org.name,
    role,
    assignedGateId: null,
    sessionId: randomUUID(),
  };
}

export async function addMember(orgCtx: AuthContext, role: MembershipRole): Promise<AuthContext> {
  counter++;
  const user = await db.user.create({
    data: { email: `member${counter}-${randomUUID().slice(0, 6)}@exemplo.test`, name: `Membro ${counter}`, passwordHash: "x" },
  });
  await db.membership.create({ data: { userId: user.id, organizationId: orgCtx.organizationId, role } });
  return {
    ...orgCtx,
    userId: user.id,
    userName: user.name,
    userEmail: user.email,
    role,
    assignedGateId: null,
    sessionId: randomUUID(),
  };
}

export async function createPublishedEvent(ctx: AuthContext, opts: { quantity?: number; priceMinor?: bigint } = {}) {
  counter++;
  const event = await db.event.create({
    data: {
      organizationId: ctx.organizationId,
      slug: `evento-${counter}-${randomUUID().slice(0, 6)}`,
      title: `Evento ${counter}`,
      venueName: "Centro de Congressos",
      city: "Lisboa",
      country: "PT",
      timezone: "Europe/Lisbon",
      startsAt: new Date(Date.now() + 7 * 86400_000),
      endsAt: new Date(Date.now() + 8 * 86400_000),
      capacity: 10_000,
      currency: "EUR",
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
  const batch = await db.ticketBatch.create({
    data: {
      organizationId: ctx.organizationId,
      eventId: event.id,
      name: "Geral",
      currency: "EUR",
      priceMinor: opts.priceMinor ?? 9500n,
      quantityTotal: opts.quantity ?? 100,
      maxPerOrder: 20,
      status: "ON_SALE",
    },
  });
  return { event, batch };
}

/** Dependências dos convites da equipa (token derivado por HMAC, ADR-0019). */
export const INVITE_DEPS = { linkSecret: ORDER_SECRET };
export const checkoutDeps = { gateway, reservationMinutes: 15, orderAccessSecret: ORDER_SECRET, origin: null };

export function checkoutInput(eventSlug: string, batchId: string, quantity = 1) {
  return {
    eventSlug,
    idempotencyKey: randomUUID(),
    buyerName: "Comprador Teste",
    // Um comprador diferente por chamada: há um limite de reservas por pagar por email (ADR-0023).
    buyerEmail: `comprador-${randomUUID().slice(0, 8)}@exemplo.test`,
    items: [{ batchId, quantity }],
  };
}

/** Compra completa em modo mock: checkout + webhook assinado de sucesso. */
export async function purchase(eventSlug: string, batchId: string, quantity = 1) {
  const result = await startCheckout(db, checkoutInput(eventSlug, batchId, quantity), checkoutDeps);
  const payment = await db.payment.findFirstOrThrow({ where: { orderId: result.orderId } });
  const hook = buildMockWebhook(WEBHOOK_SECRET, {
    type: "payment.succeeded",
    providerReference: payment.providerReference ?? "",
    amountMinor: payment.amountMinor,
    currency: payment.currency,
  });
  await processPaymentWebhook(db, gateway, hook.rawBody, hook.headers, signer);
  const tickets = await db.ticket.findMany({ where: { orderId: result.orderId } });
  return { ...result, payment, tickets };
}

export function tokenFor(ticket: { id: string; eventId: string; qrVersion: number }): string {
  return signer({ t: ticket.id, e: ticket.eventId, v: ticket.qrVersion });
}
