import { randomUUID } from "node:crypto";
import { ShieldAlert } from "lucide-react";
import { notFound } from "next/navigation";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { getOrderRefundState, isRetryable } from "@/modules/payments/application/refunds";
import { isAppError } from "@/shared/domain/errors";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtMoney, ORDER_STATUS, REFUND_STATUS, TICKET_STATUS } from "@/shared/ui/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { DecideRequestForms, RetryRefundButton, StaffRefundForm } from "../../forms";

export const metadata = { title: "Reembolso do pedido" };

const PROVIDER_LABEL: Record<string, string> = {
  MOCK: "Pagamento simulado",
  MULTICAIXA_EXPRESS: "Multicaixa Express",
  MBWAY: "MB WAY",
  MULTIBANCO: "Multibanco",
  CARD: "Cartão",
  BANK_TRANSFER: "Transferência bancária",
};

export default async function OrderRefundPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth("order.read");
  const { id } = await params;
  let state;
  try {
    state = await getOrderRefundState(db, ctx, id);
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { order, currency, tickets, payment, openRequest } = state;
  const tz = order.event.timezone;
  const canRefund = can(ctx, "finance.refund");
  const st = ORDER_STATUS[order.status];
  const codeOf = new Map(tickets.map((t) => [t.id, t.publicCode]));
  const refundableOrder = ["PAID", "PARTIALLY_REFUNDED", "PAYMENT_REVIEW"].includes(order.status);
  // O que ainda pode ser devolvido por bilhetes válidos (ou o pagamento inteiro, sem bilhetes emitidos).
  const refundableTicketsMinor = tickets.filter((t) => t.refundable).reduce((a, t) => a + t.netMinor, 0n);
  const refundableMinor = state.wholePaymentOnly
    ? state.remainingMinor
    : refundableTicketsMinor < state.remainingMinor
      ? refundableTicketsMinor
      : state.remainingMinor;
  // Parte retida pela organização em reembolsos com valor menor do que o dos bilhetes.
  const retainedMinor = order.refunds
    .filter((r) => r.status !== "REJECTED" && r.status !== "REQUESTED" && r.tickets.length > 0)
    .reduce((a, r) => a + r.tickets.reduce((x, t) => x + t.amountMinor, 0n) - r.amountMinor, 0n);
  const showForm = canRefund && refundableOrder && !!payment && !openRequest && refundableMinor > 0n;
  const now = new Date();
  const inProgressMinor = state.committedMinor - state.refundedMinor - (openRequest?.amountMinor ?? 0n);

  return (
    <>
      <PageHeader
        eyebrow={order.event.title}
        title={`Pedido ${order.publicCode}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone={st.tone}>{st.label}</StatusPill>
            <span>
              {order.buyerName} · {order.buyerEmail}
            </span>
          </span>
        }
        actions={
          <ButtonLink href="/app/reembolsos" variant="secondary" className="whitespace-nowrap">
            Voltar aos reembolsos
          </ButtonLink>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        {/* min-w-0: sem isto a coluna da grelha cresce até à largura mínima da tabela e a página transborda no telemóvel. */}
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader eyebrow="Pagamento" title="Resumo do pedido" />
            <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="label-caps">Total pago</dt>
                <dd className="tabular mt-1 font-display text-xl font-bold">{fmtMoney(order.totalMinor, currency)}</dd>
                {order.discountMinor > 0n && (
                  <dd className="tabular text-xs text-muted">
                    Cupão {order.couponCode} −{fmtMoney(order.discountMinor, currency)}
                  </dd>
                )}
              </div>
              <div>
                <dt className="label-caps">Reembolsado</dt>
                <dd className="tabular mt-1 font-display text-xl font-bold">{fmtMoney(state.refundedMinor, currency)}</dd>
                {inProgressMinor > 0n && (
                  <dd className="tabular text-xs text-muted">+{fmtMoney(inProgressMinor, currency)} em processamento</dd>
                )}
                {openRequest && (
                  <dd className="tabular text-xs text-muted">+{fmtMoney(openRequest.amountMinor, currency)} pedido pelo comprador</dd>
                )}
                {retainedMinor > 0n && (
                  <dd className="tabular text-xs text-muted">{fmtMoney(retainedMinor, currency)} retidos pela organização</dd>
                )}
              </div>
              <div>
                <dt className="label-caps">Ainda reembolsável</dt>
                <dd className="tabular mt-1 font-display text-xl font-bold">{fmtMoney(refundableMinor, currency)}</dd>
              </div>
              <div>
                <dt className="label-caps">Meio de pagamento</dt>
                <dd className="mt-1 font-medium">{payment ? PROVIDER_LABEL[payment.provider] : "—"}</dd>
                {order.paidAt && <dd className="text-xs text-muted">Pago em {formatInZone(order.paidAt, tz)}</dd>}
              </div>
            </dl>
            {!payment && (
              <div className="mt-4">
                <Alert tone="warning" title="Sem pagamento confirmado por devolver">
                  {order.status === "PAYMENT_REVIEW"
                    ? "O montante recebido não coincide com o pedido. Resolva diretamente com o processador de pagamentos."
                    : "Este pedido já foi totalmente reembolsado ou nunca foi pago."}
                </Alert>
              </div>
            )}
          </Card>

          <Card className="p-0 sm:p-0">
            <div className="px-5 pt-5 sm:px-6 sm:pt-6">
              <CardHeader eyebrow="Bilhetes" title="Valor de cada bilhete" />
              {order.discountMinor > 0n && (
                <p className="-mt-2 mb-4 text-xs text-muted">
                  O desconto do cupão está repartido pelos bilhetes abrangidos, em proporção ao preço. A soma é o total pago.
                </p>
              )}
            </div>
            {tickets.length === 0 ? (
              <div className="px-5 pb-5 sm:px-6 sm:pb-6">
                <EmptyState title="Sem bilhetes emitidos" description="O pagamento chegou sem lugares disponíveis." />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="bg-surface/80 text-left">
                    <tr className="border-y border-divider">
                      <th scope="col" className="label-caps px-5 py-3">Bilhete</th>
                      <th scope="col" className="label-caps px-5 py-3">Lote</th>
                      <th scope="col" className="label-caps px-5 py-3">Estado</th>
                      <th scope="col" className="label-caps px-5 py-3 text-right">Valor líquido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tickets.map((t) => {
                      const ts = TICKET_STATUS[t.status];
                      return (
                        <tr key={t.id} className="border-b border-divider last:border-0">
                          <td className="px-5 py-3 font-mono text-xs">{t.publicCode}</td>
                          <td className="px-5 py-3">{t.batchName}</td>
                          <td className="px-5 py-3">
                            <StatusPill tone={ts.tone}>{ts.label}</StatusPill>
                          </td>
                          <td className="tabular px-5 py-3 text-right font-semibold">{fmtMoney(t.netMinor, currency)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader eyebrow="Histórico" title="Reembolsos deste pedido" />
            {order.refunds.length === 0 ? (
              <p className="text-sm text-muted">Ainda sem reembolsos.</p>
            ) : (
              <ul className="space-y-3">
                {order.refunds.map((r) => {
                  const rs = REFUND_STATUS[r.status];
                  return (
                    <li key={r.id} className="rounded-2xl border border-divider bg-surface-lowest p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <StatusPill tone={rs.tone}>{rs.label}</StatusPill>
                            <span className="text-xs text-muted">
                              {r.source === "BUYER" ? "Pedido pelo comprador" : `Criado por ${r.requestedBy?.name ?? "—"}`} ·{" "}
                              {formatInZone(r.createdAt, tz)}
                            </span>
                          </div>
                          <p className="text-sm">“{r.reason}”</p>
                          <p className="mt-1 font-mono text-xs text-muted">
                            {r.tickets.length > 0 ? r.tickets.map((t) => codeOf.get(t.ticketId)).join(", ") : "Pagamento inteiro"}
                          </p>
                          {r.decidedBy && r.source === "BUYER" && (
                            <p className="mt-1 text-xs text-muted">
                              {r.status === "REJECTED" ? "Recusado" : "Aprovado"} por {r.decidedBy.name}
                              {r.decidedAt && ` · ${formatInZone(r.decidedAt, tz)}`}
                            </p>
                          )}
                          {r.rejectionReason && <p className="mt-1 text-xs">Motivo da recusa: {r.rejectionReason}</p>}
                          {r.failureReason && <p className="mt-1 text-xs font-medium text-danger-ink">{r.failureReason}</p>}
                        </div>
                        <p className="tabular font-display text-lg font-bold">{fmtMoney(r.amountMinor, currency)}</p>
                      </div>
                      {canRefund && isRetryable(r, now) && (
                        <div className="mt-3">
                          <RetryRefundButton refundId={r.id} orderId={order.id} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <aside className="min-w-0 space-y-6">
          {openRequest && (
            <Card>
              <CardHeader eyebrow="Pedido do comprador" title="Ação de reembolso" />
              <dl className="mb-4 space-y-3 text-sm">
                <div>
                  <dt className="label-caps">Motivo declarado</dt>
                  <dd className="mt-0.5">“{openRequest.reason}”</dd>
                </div>
                <div>
                  <dt className="label-caps">Bilhetes</dt>
                  <dd className="mt-0.5 font-mono text-xs">{openRequest.tickets.map((t) => codeOf.get(t.ticketId)).join(", ")}</dd>
                </div>
                <div>
                  <dt className="label-caps">Valor a devolver</dt>
                  <dd className="tabular mt-0.5 font-display text-2xl font-bold">{fmtMoney(openRequest.amountMinor, currency)}</dd>
                </div>
                <div className="text-xs text-muted">Pedido em {formatInZone(openRequest.createdAt, tz)}</div>
              </dl>
              {canRefund ? (
                <DecideRequestForms refundId={openRequest.id} orderId={order.id} />
              ) : (
                <p className="text-sm text-muted">Só quem tem permissão de reembolsos pode decidir este pedido.</p>
              )}
            </Card>
          )}

          {showForm && (
            <Card>
              <CardHeader eyebrow="Equipa" title="Novo reembolso" />
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-danger-line bg-surface-lowest p-3 text-xs text-on-surface-variant">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger-ink" aria-hidden />
                <p>
                  Os bilhetes escolhidos passam a <strong>reembolsado</strong> e são recusados em todas as portarias, incluindo terminais offline
                  na sincronização seguinte. Os lugares voltam ao lote.
                </p>
              </div>
              <StaffRefundForm
                orderId={order.id}
                currency={currency}
                idempotencyKey={randomUUID()}
                wholePaymentMinor={state.wholePaymentOnly ? state.remainingMinor.toString() : null}
                tickets={tickets.map((t) => ({
                  id: t.id,
                  publicCode: t.publicCode,
                  batchName: t.batchName,
                  netMinor: t.netMinor.toString(),
                  refundable: t.refundable,
                  statusLabel: TICKET_STATUS[t.status].label,
                }))}
              />
            </Card>
          )}

          {!openRequest && !showForm && canRefund && payment && refundableMinor <= 0n && (
            <Alert tone="neutral" title="Nada por devolver">
              Não há bilhetes válidos por reembolsar: já foram reembolsados, estão em processamento ou deram entrada.
            </Alert>
          )}
        </aside>
      </div>
    </>
  );
}
