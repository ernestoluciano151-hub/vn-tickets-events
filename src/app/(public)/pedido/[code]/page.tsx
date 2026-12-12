import { CalendarDays, Clock, MapPin, ShieldAlert } from "lucide-react";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { randomUUID } from "node:crypto";
import { getBuyerRefundState } from "@/modules/payments/application/refunds";
import { buyerMayRequestRefund } from "@/modules/payments/domain/refunds";
import { verifyOrderAccessToken } from "@/modules/ticketing/application/order-access";
import { signQrToken } from "@/modules/ticketing/domain/qr-token";
import { getQrKeys } from "@/modules/ticketing/infrastructure/keys";
import { formatDateRange, formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { fmtMoney, ORDER_STATUS, REFUND_STATUS, TICKET_STATUS } from "@/shared/ui/format";
import { Alert, ButtonLink, EmptyState, StatusPill } from "@/shared/ui/primitives";
import { RefreshWhilePending } from "./refresh";
import { BuyerRefundForm } from "./refund-form";

/** Pedidos com bilhetes emitidos (incluindo os reembolsados, para mostrar o estado de cada bilhete). */
const ISSUED_STATUSES = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];

export const metadata = { title: "O seu pedido", robots: { index: false } };

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ k?: string }> };

export default async function OrderPage({ params, searchParams }: Props) {
  const { code } = await params;
  const { k } = await searchParams;
  if (!/^VN-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code)) notFound();

  const order = await db.order.findUnique({
    where: { publicCode: code },
    include: {
      event: true,
      items: true,
      tickets: { include: { batch: { select: { name: true } } }, orderBy: [{ batchId: "asc" }, { sequence: "asc" }] },
      payments: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  const env = getEnv();
  const jar = await cookies();
  const token = k ?? jar.get(`vn_order_${code}`)?.value;
  // Mesma resposta para pedido inexistente e token inválido (não revelar existência).
  if (!order || !verifyOrderAccessToken(env.ORDER_ACCESS_SECRET, order.id, token)) notFound();

  const status = ORDER_STATUS[order.status];
  const issued = ISSUED_STATUSES.includes(order.status);
  const keys = issued ? getQrKeys() : null;
  const refunds = issued || order.status === "PAYMENT_REVIEW" ? await getBuyerRefundState(db, order.id) : null;
  const policy = buyerMayRequestRefund(order.event, order.status, new Date());
  const requestable = refunds?.tickets.filter((t) => t.refundable) ?? [];
  const canRequest = !!refunds && policy.allowed && !refunds.openRequest && !!refunds.payment && requestable.length > 0;
  const codeOf = new Map(order.tickets.map((t) => [t.id, t.publicCode]));
  const tickets = await Promise.all(
    order.tickets.map(async (t) => {
      const qr =
        keys && t.status !== "REFUNDED" && t.status !== "CANCELLED"
          ? await QRCode.toString(signQrToken(keys, { t: t.id, e: t.eventId, v: t.qrVersion }), {
              type: "svg",
              errorCorrectionLevel: "M",
              margin: 1,
            })
          : null;
      return { ...t, qr };
    }),
  );
  const lastPayment = order.payments[0];
  const shareUrl = `${env.APP_URL}/pedido/${order.publicCode}?k=${token}`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      {order.status === "PENDING_PAYMENT" && <RefreshWhilePending />}
      <header className="glass mb-6 flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="label-caps">Pedido {order.publicCode}</p>
          <h1 className="mt-1 text-2xl font-bold">{order.event.title}</h1>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-on-surface-variant">
            <span className="flex items-center gap-1.5">
              <CalendarDays className="h-4 w-4 text-brand" aria-hidden />
              {formatDateRange(order.event.startsAt, order.event.endsAt, order.event.timezone)}
            </span>
            <span className="flex items-center gap-1.5">
              <MapPin className="h-4 w-4 text-brand" aria-hidden />
              {order.event.venueName}, {order.event.city}
            </span>
          </div>
        </div>
        <div className="text-left sm:text-right">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          <p className="tabular mt-2 font-display text-2xl font-bold">{fmtMoney(order.totalMinor, order.currency)}</p>
          {order.discountMinor > 0n && (
            <p className="tabular text-xs text-on-surface-variant">
              Subtotal {fmtMoney(order.subtotalMinor, order.currency)} · desconto {order.couponCode}{" "}
              <span className="text-success-ink">−{fmtMoney(order.discountMinor, order.currency)}</span>
            </p>
          )}
        </div>
      </header>

      {order.status === "PENDING_PAYMENT" && (
        <div className="space-y-3">
          {lastPayment?.status === "FAILED" ? (
            <Alert tone="danger" title="O pagamento foi recusado.">
              A reserva mantém-se até {formatInZone(order.reservationExpiresAt, order.event.timezone, { dateStyle: undefined })}.
              Pode tentar novamente.
            </Alert>
          ) : (
            <Alert tone="warning" title="A aguardar confirmação do pagamento.">
              <span className="flex items-center gap-1.5">
                <Clock className="h-4 w-4" aria-hidden /> Os bilhetes são emitidos assim que o processador confirmar o pagamento.
                Esta página atualiza automaticamente.
              </span>
            </Alert>
          )}
          {lastPayment?.provider === "MOCK" && (
            <ButtonLink href={`/pagamento-simulado/${lastPayment.id}`} variant="accent">
              Voltar ao pagamento
            </ButtonLink>
          )}
        </div>
      )}
      {(order.status === "EXPIRED" || order.status === "CANCELLED") && (
        <EmptyState
          title="Esta reserva já não está ativa"
          description="O pagamento não foi confirmado dentro do prazo e os lugares foram libertados."
          action={<ButtonLink href={`/e/${order.event.slug}`}>Voltar ao evento</ButtonLink>}
        />
      )}
      {order.status === "PAYMENT_REVIEW" && (
        <Alert tone="warning" title="O seu pagamento está em revisão.">
          Recebemos o pagamento mas é necessária uma verificação manual. A equipa do organizador será notificada; não volte a
          pagar.
        </Alert>
      )}

      {order.status === "REFUNDED" && (
        <div className="mb-4">
          <Alert tone="neutral" title="Este pedido foi reembolsado.">
            Os bilhetes deixaram de dar entrada. O valor é devolvido pelo mesmo meio de pagamento.
          </Alert>
        </div>
      )}

      {issued && (
        <>
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-divider bg-surface-lowest p-4 text-sm text-on-surface-variant">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <p>
              Guarde esta página. Cada QR Code dá acesso a uma única entrada — não o partilhe publicamente. Link privado do
              pedido: <span className="break-all font-mono text-xs">{shareUrl}</span>
            </p>
          </div>
          <ul className="grid gap-5 md:grid-cols-2">
            {tickets.map((t) => {
              const ts = TICKET_STATUS[t.status];
              return (
                <li key={t.id} className="glass overflow-hidden">
                  <div className="flex items-center justify-between bg-navy px-5 py-3 text-white">
                    <span className="font-display text-sm font-semibold">{t.batch.name}</span>
                    <span className="font-mono text-xs text-slate-300">{t.publicCode}</span>
                  </div>
                  <div className="flex flex-col items-center gap-4 p-5 sm:flex-row sm:items-start">
                    {t.qr ? (
                      <div
                        className="w-44 shrink-0 rounded-xl bg-white p-2 shadow-sm [&>svg]:h-auto [&>svg]:w-full"
                        role="img"
                        aria-label={`QR Code do bilhete ${t.publicCode}`}
                        dangerouslySetInnerHTML={{ __html: t.qr }}
                      />
                    ) : (
                      <div className="flex h-44 w-44 items-center justify-center rounded-xl bg-surface-container text-center text-xs text-muted">
                        QR indisponível
                      </div>
                    )}
                    <dl className="w-full space-y-2 text-sm">
                      <div>
                        <dt className="label-caps">Titular</dt>
                        <dd className="font-semibold">{t.holderName}</dd>
                      </div>
                      <div>
                        <dt className="label-caps">Estado</dt>
                        <dd className="mt-0.5">
                          <StatusPill tone={ts.tone}>{ts.label}</StatusPill>
                        </dd>
                      </div>
                      <div>
                        <dt className="label-caps">Código manual</dt>
                        <dd className="font-mono text-sm">{t.publicCode}</dd>
                      </div>
                    </dl>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {refunds && (refunds.order.refunds.length > 0 || canRequest) && (
        <section className="glass mt-6 p-5 sm:p-6" aria-labelledby="refunds-title">
          <h2 id="refunds-title" className="text-lg font-semibold">
            Reembolsos
          </h2>
          {refunds.order.refunds.length > 0 && (
            <ul className="mt-4 space-y-3">
              {refunds.order.refunds.map((r) => {
                const rs = REFUND_STATUS[r.status];
                return (
                  <li key={r.id} className="rounded-xl border border-divider bg-surface-lowest p-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <StatusPill tone={rs.tone}>{r.status === "REQUESTED" ? "Em análise" : rs.label}</StatusPill>
                        <span className="text-xs text-muted">{formatInZone(r.createdAt, order.event.timezone)}</span>
                      </span>
                      <span className="tabular font-semibold">{fmtMoney(r.amountMinor, order.currency)}</span>
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted">
                      {r.tickets.length > 0 ? r.tickets.map((t) => codeOf.get(t.ticketId)).join(", ") : "Pagamento inteiro"}
                    </p>
                    {r.status === "REJECTED" && r.rejectionReason && (
                      <p className="mt-1 text-xs">Motivo da recusa: {r.rejectionReason}</p>
                    )}
                    {(r.status === "PROCESSING" || r.status === "FAILED") && (
                      <p className="mt-1 text-xs text-muted">Aprovado. A devolução está a ser processada.</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {canRequest && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-semibold text-brand">Pedir reembolso</summary>
              <div className="mt-4">
                <BuyerRefundForm
                  code={order.publicCode}
                  accessToken={k ?? null}
                  currency={order.currency}
                  idempotencyKey={randomUUID()}
                  tickets={requestable.map((t) => ({
                    id: t.id,
                    publicCode: t.publicCode,
                    batchName: t.batchName,
                    netMinor: t.netMinor.toString(),
                  }))}
                />
              </div>
            </details>
          )}
          {!canRequest && !policy.allowed && issued && order.status !== "REFUNDED" && (
            <p className="mt-3 text-xs text-muted">{policy.reason}</p>
          )}
        </section>
      )}
    </div>
  );
}
