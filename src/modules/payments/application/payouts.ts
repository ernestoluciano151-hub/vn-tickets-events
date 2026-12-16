import type { Currency, PayoutStatus, Prisma, PrismaClient } from "@prisma/client";
import { queuePayoutEmail } from "@/modules/notifications/application/emails";
import { z } from "zod";
import { type AuthContext, assertCan } from "@/modules/identity/domain/auth-context";
import { assertPlatformAccess, type PlatformActor } from "@/modules/platform/application/admin";
import { parseOrThrow } from "@/shared/application/validation";
import { AppError } from "@/shared/domain/errors";
import { type CurrencyCode, CURRENCIES, MoneyError, money, parseMajorToMinor } from "@/shared/domain/money";
import { enqueueOutbox, recordAudit } from "@/shared/infrastructure/audit";
import { type DbClient, type Tx, isUniqueViolation } from "@/shared/infrastructure/db";
import { logger } from "@/shared/infrastructure/logger";
import type { PayoutGateway } from "../domain/payout-gateway";
import {
  OPEN_PAYOUT_STATUSES,
  PAYOUT_MIN_MINOR,
  PAYOUT_REJECTION_MAX,
  PAYOUT_REJECTION_MIN,
  PAYOUT_STUCK_AFTER_MS,
  type EventNet,
  type WalletBalance,
  accountCooldownEndsAt,
  computeWallet,
  eventReleaseAt,
  isEventReleased,
  parseIban,
} from "../domain/payouts";

/**
 * Carteira e levantamentos (ADR-0016).
 *
 * A organização vê o saldo (derivado do ledger), define a conta de destino e pede levantamentos.
 * A plataforma (super-admin com 2FA recente) aprova ou recusa; a transferência é feita pelo provider
 * bancário fora da transação e só o pagamento confirmado é lançado no ledger (`PAYOUT`, negativo).
 * Em modo simulado nenhum dinheiro se move.
 */

const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];
const PENDING_REFUND_STATUSES = ["REQUESTED", "APPROVED", "PROCESSING", "FAILED"] as const;

/* ------------------------------------------------------------------ saldo */

export interface EventNetRow extends EventNet {
  title: string;
  timezone: string;
  currency: CurrencyCode;
  releaseAt: Date | null;
  released: boolean;
}

export interface CurrencyWallet extends WalletBalance {
  currency: CurrencyCode;
  paidOutMinor: bigint;
  events: EventNetRow[];
}

/**
 * Saldo por moeda. `excludePayoutId` tira um levantamento das reservas (usado na aprovação,
 * para verificar se o próprio levantamento continua coberto).
 */
async function loadWallets(
  client: DbClient,
  organizationId: string,
  now: Date,
  excludePayoutId?: string,
): Promise<Map<CurrencyCode, CurrencyWallet>> {
  const [ledger, paidOut, eventRows, pendingRefunds, openPayouts] = await Promise.all([
    client.ledgerEntry.groupBy({ by: ["currency"], where: { organizationId }, _sum: { amountMinor: true } }),
    client.ledgerEntry.groupBy({ by: ["currency"], where: { organizationId, type: "PAYOUT" }, _sum: { amountMinor: true } }),
    client.$queryRaw<
      { eventId: string; title: string; status: string; endsAt: Date; timezone: string; currency: CurrencyCode; netMinor: bigint }[]
    >`
      SELECT e.id AS "eventId", e.title, e.status::text AS status, e.ends_at AS "endsAt", e.timezone,
             l.currency::text AS currency, SUM(l.amount_minor)::bigint AS "netMinor"
        FROM ledger_entries l
        LEFT JOIN payments p ON l.reference_type = 'Payment' AND p.id::text = l.reference_id
        LEFT JOIN refunds r ON l.reference_type = 'Refund' AND r.id::text = l.reference_id
        JOIN orders o ON o.id = COALESCE(p.order_id, r.order_id)
        JOIN events e ON e.id = o.event_id
       WHERE l.organization_id = ${organizationId}::uuid AND l.type IN ('ORDER_PAYMENT', 'REFUND')
       GROUP BY e.id, l.currency
       ORDER BY e.ends_at DESC`,
    client.refund.findMany({
      where: { organizationId, status: { in: [...PENDING_REFUND_STATUSES] } },
      select: { amountMinor: true, currency: true, event: { select: { status: true, endsAt: true } } },
    }),
    client.payoutRequest.groupBy({
      by: ["currency"],
      where: { organizationId, status: { in: [...OPEN_PAYOUT_STATUSES] }, ...(excludePayoutId ? { id: { not: excludePayoutId } } : {}) },
      _sum: { amountMinor: true },
    }),
  ]);

  const wallets = new Map<CurrencyCode, CurrencyWallet>();
  for (const currency of CURRENCY_CODES) {
    const events: EventNetRow[] = eventRows
      .filter((e) => e.currency === currency)
      .map((e) => ({ ...e, netMinor: BigInt(e.netMinor), releaseAt: eventReleaseAt(e), released: isEventReleased(e, now) }));
    const pendingRefundsReleasedMinor = pendingRefunds
      .filter((r) => r.currency === currency && isEventReleased(r.event, now))
      .reduce((a, r) => a + r.amountMinor, 0n);
    const balance = computeWallet(
      {
        ledgerMinor: ledger.find((l) => l.currency === currency)?._sum.amountMinor ?? 0n,
        events,
        pendingRefundsReleasedMinor,
        openPayoutsMinor: openPayouts.find((p) => p.currency === currency)?._sum.amountMinor ?? 0n,
      },
      now,
    );
    wallets.set(currency, {
      ...balance,
      currency,
      paidOutMinor: -(paidOut.find((p) => p.currency === currency)?._sum.amountMinor ?? 0n),
      events,
    });
  }
  return wallets;
}

const payoutInclude = {
  requestedBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
} satisfies Prisma.PayoutRequestInclude;

export type OrgPayoutRow = Prisma.PayoutRequestGetPayload<{ include: typeof payoutInclude }>;

/** Página da carteira (finance.read). */
export async function getWallet(db: PrismaClient, ctx: AuthContext, now = new Date()) {
  assertCan(ctx, "finance.read");
  const [org, wallets, accounts, payouts] = await Promise.all([
    db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { baseCurrency: true, country: true } }),
    loadWallets(db, ctx.organizationId, now),
    db.payoutAccount.findMany({ where: { organizationId: ctx.organizationId }, include: { updatedBy: { select: { name: true } } } }),
    db.payoutRequest.findMany({
      where: { organizationId: ctx.organizationId },
      include: payoutInclude,
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);
  // Mostra a moeda base e qualquer outra com movimento, conta ou levantamento.
  const currencies = CURRENCY_CODES.filter((c) => {
    const w = wallets.get(c)!;
    return (
      c === org.baseCurrency ||
      w.ledgerMinor !== 0n ||
      w.events.length > 0 ||
      accounts.some((a) => a.currency === c) ||
      payouts.some((p) => p.currency === c)
    );
  });
  return {
    baseCurrency: org.baseCurrency as CurrencyCode,
    timezone: org.country === "AO" ? "Africa/Luanda" : "Europe/Lisbon",
    wallets: currencies.map((c) => {
      const account = accounts.find((a) => a.currency === c) ?? null;
      return {
        ...wallets.get(c)!,
        account,
        cooldownEndsAt: account ? accountCooldownEndsAt(account.updatedAt) : null,
        openPayout: payouts.find((p) => p.currency === c && (OPEN_PAYOUT_STATUSES as readonly string[]).includes(p.status)) ?? null,
        minMinor: PAYOUT_MIN_MINOR[c],
      };
    }),
    payouts,
  };
}

/* ------------------------------------------------------------------ conta de destino */

const currencySchema = z.enum(CURRENCY_CODES as [CurrencyCode, ...CurrencyCode[]], { error: "Moeda inválida." });

const accountSchema = z.object({
  currency: currencySchema,
  holderName: z.string().trim().min(2, "Indique o titular da conta.").max(120, "Máximo 120 caracteres."),
  iban: z.string().trim().min(1, "Indique o IBAN.").max(50, "IBAN inválido."),
});

/**
 * Define ou muda a conta de destino de uma moeda (só o organizador). Guarda apenas o IBAN
 * mascarado. Bloqueia os levantamentos nas 24 h seguintes e não é permitida com um
 * levantamento em aberto nessa moeda.
 */
export async function setPayoutAccount(
  db: PrismaClient,
  ctx: AuthContext,
  raw: { currency: unknown; holderName: unknown; iban: unknown },
): Promise<{ ibanMasked: string }> {
  assertCan(ctx, "finance.payout_account");
  const input = parseOrThrow(accountSchema, raw);
  const iban = parseIban(input.iban, input.currency);
  if (!iban.ok) throw new AppError("VALIDATION", iban.error, { iban: iban.error });

  await db.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const open = await tx.payoutRequest.findFirst({
      where: { organizationId: ctx.organizationId, currency: input.currency, status: { in: [...OPEN_PAYOUT_STATUSES] } },
      select: { id: true },
    });
    if (open) throw new AppError("CONFLICT", "Há um levantamento em curso nesta moeda. Cancele-o ou espere que termine antes de mudar a conta.");
    const previous = await tx.payoutAccount.findUnique({
      where: { organizationId_currency: { organizationId: ctx.organizationId, currency: input.currency } },
    });
    await tx.payoutAccount.upsert({
      where: { organizationId_currency: { organizationId: ctx.organizationId, currency: input.currency } },
      create: {
        organizationId: ctx.organizationId,
        currency: input.currency,
        holderName: input.holderName,
        ibanMasked: iban.masked,
        ibanCountry: iban.country,
        updatedByUserId: ctx.userId,
      },
      update: { holderName: input.holderName, ibanMasked: iban.masked, ibanCountry: iban.country, updatedByUserId: ctx.userId },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: previous ? "payout.account_changed" : "payout.account_created",
      entityType: "PayoutAccount",
      entityId: `${ctx.organizationId}:${input.currency}`,
      metadata: { currency: input.currency, ibanMasked: iban.masked, previousIbanMasked: previous?.ibanMasked ?? null },
    });
    await enqueueOutbox(tx, {
      organizationId: ctx.organizationId,
      topic: "payout.account_changed",
      payload: { currency: input.currency },
    });
  });
  return { ibanMasked: iban.masked };
}

async function lockOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
}

/* ------------------------------------------------------------------ organização: pedir / cancelar */

const requestSchema = z.object({
  currency: currencySchema,
  amount: z.string().max(30).optional(),
  idempotencyKey: z.uuid({ error: "Formulário inválido. Recarregue a página." }),
});

function parseAmount(raw: string | undefined, currency: CurrencyCode, availableMinor: bigint): bigint {
  if (!raw || raw.trim() === "") return availableMinor;
  try {
    return parseMajorToMinor(raw, currency);
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError("VALIDATION", "Valor inválido.", { amount: "Valor inválido." });
    throw error;
  }
}

/**
 * Pedido de levantamento (finance.payout). Idempotente pela chave do formulário. O saldo é
 * recalculado com a organização bloqueada; um trigger na BD repete a verificação contra o ledger.
 */
export async function requestPayout(
  db: PrismaClient,
  ctx: AuthContext,
  raw: { currency: unknown; amount?: unknown; idempotencyKey: unknown },
  now = new Date(),
): Promise<{ payoutId: string; replay: boolean }> {
  assertCan(ctx, "finance.payout");
  const input = parseOrThrow(requestSchema, raw);

  const existing = await db.payoutRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing) {
    if (existing.organizationId !== ctx.organizationId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
    return { payoutId: existing.id, replay: true };
  }

  try {
    return await db.$transaction(async (tx) => {
      await lockOrganization(tx, ctx.organizationId);
      const replay = await tx.payoutRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (replay) {
        if (replay.organizationId !== ctx.organizationId) throw new AppError("CONFLICT", "Formulário inválido. Recarregue a página.");
        return { payoutId: replay.id, replay: true };
      }
      const account = await tx.payoutAccount.findUnique({
        where: { organizationId_currency: { organizationId: ctx.organizationId, currency: input.currency } },
      });
      if (!account) throw new AppError("CONFLICT", "Defina primeiro a conta bancária de destino para esta moeda.");
      const cooldown = accountCooldownEndsAt(account.updatedAt);
      if (cooldown > now) {
        throw new AppError("CONFLICT", "A conta de destino mudou há menos de 24 horas. Por segurança, os levantamentos ficam bloqueados até lá.");
      }
      const open = await tx.payoutRequest.findFirst({
        where: { organizationId: ctx.organizationId, currency: input.currency, status: { in: [...OPEN_PAYOUT_STATUSES] } },
        select: { id: true },
      });
      if (open) throw new AppError("CONFLICT", "Já há um levantamento em curso nesta moeda. Espere que termine ou cancele-o.");

      const wallet = (await loadWallets(tx, ctx.organizationId, now)).get(input.currency)!;
      const amountMinor = parseAmount(input.amount, input.currency, wallet.availableMinor);
      const min = PAYOUT_MIN_MINOR[input.currency];
      if (amountMinor < min) {
        const msg = wallet.availableMinor < min ? "O saldo disponível ainda não chega ao valor mínimo de levantamento." : "O valor está abaixo do mínimo de levantamento.";
        throw new AppError("VALIDATION", msg, { amount: msg });
      }
      if (amountMinor > wallet.availableMinor) {
        const msg = "O valor não pode exceder o saldo disponível.";
        throw new AppError("VALIDATION", msg, { amount: msg });
      }

      const payout = await tx.payoutRequest.create({
        data: {
          organizationId: ctx.organizationId,
          amountMinor,
          currency: input.currency,
          destinationLabel: account.holderName,
          ibanMasked: account.ibanMasked,
          isSimulated: true,
          idempotencyKey: input.idempotencyKey,
          requestedByUserId: ctx.userId,
        },
      });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "payout.requested",
        entityType: "PayoutRequest",
        entityId: payout.id,
        metadata: { amountMinor: amountMinor.toString(), currency: input.currency, ibanMasked: account.ibanMasked },
      });
      await enqueueOutbox(tx, { organizationId: ctx.organizationId, topic: "payout.requested", payload: { payoutId: payout.id } });
      return { payoutId: payout.id, replay: false };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const again = await db.payoutRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (again && again.organizationId === ctx.organizationId) return { payoutId: again.id, replay: true };
      throw new AppError("CONFLICT", "Já há um levantamento em curso nesta moeda.");
    }
    mapWriteError(error);
  }
}

function mapWriteError(error: unknown): never {
  if (error instanceof Error && /levantamento excede o saldo/.test(error.message)) {
    throw new AppError("CONFLICT", "O valor excede o saldo da carteira.");
  }
  throw error;
}

/** A organização cancela um pedido que a plataforma ainda não decidiu. */
export async function cancelPayout(db: PrismaClient, ctx: AuthContext, payoutId: string): Promise<void> {
  assertCan(ctx, "finance.payout");
  if (!z.uuid().safeParse(payoutId).success) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
  await db.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (!payout || payout.organizationId !== ctx.organizationId) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
    if (payout.status !== "REQUESTED") throw new AppError("CONFLICT", "Só é possível cancelar um levantamento que ainda não foi decidido.");
    await tx.payoutRequest.update({
      where: { id: payout.id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelledByUserId: ctx.userId },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "payout.cancelled",
      entityType: "PayoutRequest",
      entityId: payout.id,
    });
  });
}

async function lockPayout(tx: Tx, payoutId: string) {
  await tx.$queryRaw`SELECT id FROM payout_requests WHERE id = ${payoutId}::uuid FOR UPDATE`;
  return tx.payoutRequest.findUnique({ where: { id: payoutId } });
}

/* ------------------------------------------------------------------ plataforma */

const platformInclude = {
  organization: { select: { id: true, name: true, status: true } },
  requestedBy: { select: { name: true } },
  decidedBy: { select: { email: true } },
} satisfies Prisma.PayoutRequestInclude;

export type PlatformPayoutRow = Prisma.PayoutRequestGetPayload<{ include: typeof platformInclude }>;

const HISTORY_PAGE = 25;

/** Fila da plataforma: pedidos por decidir, transferências a precisar de atenção e histórico. */
export async function getPlatformPayouts(db: PrismaClient, actor: PlatformActor, opts: { page?: number } = {}) {
  await assertPlatformAccess(db, actor);
  const finished: PayoutStatus[] = ["PAID", "REJECTED", "CANCELLED"];
  const [queue, attention, total, paidTotals] = await Promise.all([
    db.payoutRequest.findMany({ where: { status: "REQUESTED" }, include: platformInclude, orderBy: { createdAt: "asc" } }),
    db.payoutRequest.findMany({ where: { status: { in: ["PROCESSING", "FAILED", "APPROVED"] } }, include: platformInclude, orderBy: { updatedAt: "asc" } }),
    db.payoutRequest.count({ where: { status: { in: finished } } }),
    db.payoutRequest.groupBy({ by: ["currency"], where: { status: "PAID" }, _sum: { amountMinor: true }, _count: { _all: true } }),
  ]);
  const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE));
  const page = Math.min(Math.max(1, opts.page ?? 1), pages);
  const history = await db.payoutRequest.findMany({
    where: { status: { in: finished } },
    include: platformInclude,
    orderBy: { updatedAt: "desc" },
    skip: (page - 1) * HISTORY_PAGE,
    take: HISTORY_PAGE,
  });
  // Saldo disponível de cada organização com pedido por decidir, para decidir com informação.
  const now = new Date();
  const available = new Map<string, bigint>();
  for (const p of queue) {
    const w = (await loadWallets(db, p.organizationId, now, p.id)).get(p.currency as CurrencyCode)!;
    available.set(p.id, w.availableMinor);
  }
  return {
    queue: queue.map((p) => ({ ...p, availableMinor: available.get(p.id) ?? 0n })),
    attention,
    history,
    page,
    pages,
    totals: paidTotals.map((t) => ({ currency: t.currency as CurrencyCode, amountMinor: t._sum.amountMinor ?? 0n, count: t._count._all })),
  };
}

export type PayoutGatewayResolver = () => PayoutGateway;

/**
 * Aprovação pela plataforma: confirma que o saldo continua a cobrir o levantamento, passa-o a
 * `PROCESSING` e pede a transferência ao provider (fora da transação).
 */
export async function approvePayout(
  db: PrismaClient,
  actor: PlatformActor,
  resolveGateway: PayoutGatewayResolver,
  payoutId: string,
  now = new Date(),
): Promise<PayoutStatus> {
  await assertPlatformAccess(db, actor);
  if (!z.uuid().safeParse(payoutId).success) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
  resolveGateway(); // falha cedo se não houver provider neste ambiente

  await db.$transaction(async (tx) => {
    const preview = await tx.payoutRequest.findUnique({ where: { id: payoutId }, select: { organizationId: true } });
    if (!preview) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
    // Mesma ordem de locks do pedido: organização → levantamento.
    await lockOrganization(tx, preview.organizationId);
    const payout = await lockPayout(tx, payoutId);
    if (!payout) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
    if (payout.status !== "REQUESTED") throw new AppError("CONFLICT", "Este levantamento já foi decidido.");
    const org = await tx.organization.findUniqueOrThrow({ where: { id: payout.organizationId }, select: { status: true } });
    if (org.status === "SUSPENDED") throw new AppError("CONFLICT", "A organização está suspensa. Reative-a ou recuse o levantamento.");
    const wallet = (await loadWallets(tx, payout.organizationId, now, payout.id)).get(payout.currency as CurrencyCode)!;
    if (payout.amountMinor > wallet.availableMinor) {
      throw new AppError("CONFLICT", "O saldo disponível já não cobre este levantamento (houve reembolsos desde o pedido). Recuse-o com essa indicação.");
    }
    await tx.payoutRequest.update({
      where: { id: payout.id },
      data: { status: "PROCESSING", decidedByUserId: actor.userId, decidedAt: now, attempts: { increment: 1 } },
    });
    await recordAudit(tx, {
      organizationId: payout.organizationId,
      actorUserId: actor.userId,
      action: "platform.payout_approved",
      entityType: "PayoutRequest",
      entityId: payout.id,
      metadata: { amountMinor: payout.amountMinor.toString(), currency: payout.currency },
    });
  });
  return dispatchPayout(db, resolveGateway, payoutId);
}

const rejectSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(PAYOUT_REJECTION_MIN, `Indique o motivo (mín. ${PAYOUT_REJECTION_MIN} caracteres).`)
    .max(PAYOUT_REJECTION_MAX, `Máximo ${PAYOUT_REJECTION_MAX} caracteres.`),
});

/** Recusa pela plataforma (pedido por decidir ou transferência falhada). O motivo é visível à organização. */
export async function rejectPayout(db: PrismaClient, actor: PlatformActor, payoutId: string, raw: { reason: unknown }): Promise<void> {
  await assertPlatformAccess(db, actor);
  const input = parseOrThrow(rejectSchema, raw);
  if (!z.uuid().safeParse(payoutId).success) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
  await db.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (!payout) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
    if (payout.status !== "REQUESTED" && payout.status !== "FAILED") throw new AppError("CONFLICT", "Este levantamento já não pode ser recusado.");
    await tx.payoutRequest.update({
      where: { id: payout.id },
      data: {
        status: "REJECTED",
        rejectionReason: input.reason,
        decidedByUserId: actor.userId,
        decidedAt: new Date(),
      },
    });
    await recordAudit(tx, {
      organizationId: payout.organizationId,
      actorUserId: actor.userId,
      action: "platform.payout_rejected",
      entityType: "PayoutRequest",
      entityId: payout.id,
      metadata: { reason: input.reason, previousStatus: payout.status },
    });
    await enqueueOutbox(tx, { organizationId: payout.organizationId, topic: "payout.rejected", payload: { payoutId: payout.id } });
    await queuePayoutEmail(tx, payout, "REJECTED");
  });
}

export function isPayoutRetryable(p: { status: string; providerReference: string | null; updatedAt: Date }, now: Date): boolean {
  if (p.status === "FAILED") return true;
  return p.status === "PROCESSING" && !p.providerReference && now.getTime() - p.updatedAt.getTime() >= PAYOUT_STUCK_AFTER_MS;
}

/** Repete uma transferência falhada ou parada (a chave de idempotência é a mesma). */
export async function retryPayout(
  db: PrismaClient,
  actor: PlatformActor,
  resolveGateway: PayoutGatewayResolver,
  payoutId: string,
  now = new Date(),
): Promise<PayoutStatus> {
  await assertPlatformAccess(db, actor);
  if (!z.uuid().safeParse(payoutId).success) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
  resolveGateway();
  await db.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (!payout) throw new AppError("NOT_FOUND", "Levantamento não encontrado.");
    if (!isPayoutRetryable(payout, now)) throw new AppError("CONFLICT", "Este levantamento não pode ser repetido agora.");
    await tx.payoutRequest.update({
      where: { id: payout.id },
      data: { status: "PROCESSING", failureReason: null, attempts: { increment: 1 } },
    });
    await recordAudit(tx, {
      organizationId: payout.organizationId,
      actorUserId: actor.userId,
      action: "platform.payout_retried",
      entityType: "PayoutRequest",
      entityId: payout.id,
    });
  });
  return dispatchPayout(db, resolveGateway, payoutId);
}

async function dispatchPayout(db: PrismaClient, resolveGateway: PayoutGatewayResolver, payoutId: string): Promise<PayoutStatus> {
  const payout = await db.payoutRequest.findUniqueOrThrow({ where: { id: payoutId } });
  let result: Awaited<ReturnType<PayoutGateway["send"]>>;
  try {
    result = await resolveGateway().send({
      payoutId: payout.id,
      idempotencyKey: payout.id,
      amount: money(payout.amountMinor, payout.currency as CurrencyCode),
      holderName: payout.destinationLabel,
      ibanMasked: payout.ibanMasked,
    });
  } catch (error) {
    logger.error("payout.dispatch_failed", { payoutId, error: error instanceof Error ? error.message : String(error) });
    result = { providerReference: null, status: "FAILED", failureReason: "O provider não respondeu. Tente novamente." };
  }

  if (result.status === "SUCCEEDED") {
    await db.$transaction((tx) => settlePayout(tx, payoutId, result.providerReference ?? `ref_${payoutId}`));
    return "PAID";
  }
  if (result.status === "PENDING") {
    await db.payoutRequest.update({ where: { id: payoutId }, data: { providerReference: result.providerReference } });
    return "PROCESSING";
  }
  await db.$transaction(async (tx) => {
    await tx.payoutRequest.update({
      where: { id: payoutId },
      data: { status: "FAILED", failureReason: (result.failureReason ?? "Transferência recusada pelo provider.").slice(0, 500) },
    });
    await recordAudit(tx, { organizationId: payout.organizationId, action: "payout.failed", entityType: "PayoutRequest", entityId: payoutId });
  });
  return "FAILED";
}

/** Transferência confirmada: lança o levantamento no ledger. Idempotente (lock + unicidade do ledger). */
async function settlePayout(tx: Tx, payoutId: string, providerReference: string): Promise<void> {
  const payout = await lockPayout(tx, payoutId);
  if (!payout) throw new Error(`Levantamento ${payoutId} desapareceu`);
  if (payout.status === "PAID") return;
  if (payout.status !== "PROCESSING" && payout.status !== "FAILED") {
    throw new Error(`Levantamento ${payoutId} em estado ${payout.status} não pode ser confirmado`);
  }
  const now = new Date();
  await tx.payoutRequest.update({
    where: { id: payout.id },
    data: { status: "PAID", paidAt: now, providerReference, failureReason: null },
  });
  await tx.ledgerEntry.create({
    data: {
      organizationId: payout.organizationId,
      type: "PAYOUT",
      amountMinor: -payout.amountMinor,
      currency: payout.currency,
      referenceType: "PayoutRequest",
      referenceId: payout.id,
      description: `Levantamento para ${payout.ibanMasked}${payout.isSimulated ? " (simulado)" : ""}`,
    },
  });
  await recordAudit(tx, {
    organizationId: payout.organizationId,
    action: "payout.paid",
    entityType: "PayoutRequest",
    entityId: payout.id,
    metadata: { amountMinor: payout.amountMinor.toString(), currency: payout.currency, simulated: payout.isSimulated },
  });
  await enqueueOutbox(tx, { organizationId: payout.organizationId, topic: "payout.paid", payload: { payoutId: payout.id } });
  await queuePayoutEmail(tx, payout, "PAID");
}

/** Contagem para a visão geral da plataforma. */
export async function countPayoutsAwaitingPlatform(db: DbClient): Promise<number> {
  return db.payoutRequest.count({ where: { status: { in: ["REQUESTED", "FAILED"] } } });
}

export const PAYOUT_CURRENCIES: readonly Currency[] = CURRENCY_CODES;
