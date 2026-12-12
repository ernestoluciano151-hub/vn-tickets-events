import { AlertTriangle, Banknote, Inbox, Search } from "lucide-react";
import Link from "next/link";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { getRefundsOverview, isRetryable, type RefundListRow, searchOrdersForRefund } from "@/modules/payments/application/refunds";
import { getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import type { CurrencyCode } from "@/shared/domain/money";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtInt, fmtMoney, ORDER_STATUS, REFUND_STATUS } from "@/shared/ui/format";
import { Alert, Button, ButtonLink, Card, CardHeader, EmptyState, Input, KpiCard, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { RetryRefundButton } from "./forms";

export const metadata = { title: "Reembolsos" };

const orderHref = (orderId: string) => `/app/reembolsos/pedido/${orderId}`;

type Props = { searchParams: Promise<{ q?: string; p?: string }> };

export default async function RefundsPage({ searchParams }: Props) {
  const ctx = await requireAuth("finance.refund");
  const { q, p } = await searchParams;
  const [overview, results, org] = await Promise.all([
    getRefundsOverview(db, ctx, { page: Number.parseInt(p ?? "1", 10) || 1 }),
    q ? searchOrdersForRefund(db, ctx, q) : Promise.resolve(null),
    db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { baseCurrency: true } }),
  ]);
  const { queue, attention, history, totals, page, pages } = overview;
  const simulated = getPaymentsMode() === "mock";
  const now = new Date();

  return (
    <>
      <PageHeader
        eyebrow="Receita & acessos"
        title="Reembolsos"
        description="Pedidos dos compradores, reembolsos feitos pela equipa e estornos registados no ledger. Ao aprovar, os bilhetes deixam de dar entrada no momento."
      />

      {simulated && (
        <div className="mb-6">
          <Alert tone="warning" title="Modo simulado">
            Os reembolsos passam pelo processador de pagamentos simulado. Nenhum dinheiro é movido.
          </Alert>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <KpiCard
          label="Reembolsado"
          value={
            totals.length === 0
              ? fmtMoney(0n, org.baseCurrency)
              : totals.map((t) => (
                  <span key={t.currency} className="block">
                    {fmtMoney(t.amountMinor, t.currency)}
                  </span>
                ))
          }
          hint={`${fmtInt(totals.reduce((a, t) => a + t.count, 0))} reembolsos confirmados pelo processador`}
          icon={<Banknote className="h-5 w-5" />}
        />
        <KpiCard
          label="Pedidos por decidir"
          value={fmtInt(queue.length)}
          hint={queue[0] ? `O mais antigo desde ${formatInZone(queue[0].createdAt, queue[0].event.timezone)}` : "Nenhum pedido de comprador em espera"}
          icon={<Inbox className="h-5 w-5" />}
        />
        <KpiCard
          label="A precisar de atenção"
          value={fmtInt(attention.length)}
          hint="Falhados ou à espera da confirmação do processador"
          icon={<AlertTriangle className="h-5 w-5" />}
        />
      </div>

      <Card className="mb-6">
        <CardHeader eyebrow="Novo reembolso" title="Procurar pedido" />
        <form className="flex max-w-xl gap-2" role="search">
          <label htmlFor="q" className="sr-only">
            Código do pedido, email ou nome do comprador
          </label>
          <Input id="q" name="q" defaultValue={q} placeholder="VN-XXXX-XXXX, email ou nome do comprador" />
          <Button type="submit" variant="secondary" aria-label="Procurar">
            <Search className="h-4 w-4" aria-hidden />
          </Button>
        </form>
        {results && (
          <div className="mt-4">
            {results.length === 0 ? (
              <p className="text-sm text-muted">
                {q && q.trim().length < 3 ? "Escreva pelo menos 3 caracteres." : "Nenhum pedido pago encontrado."}
              </p>
            ) : (
              <ul className="divide-y divide-divider rounded-xl border border-divider">
                {results.map((o) => {
                  const st = ORDER_STATUS[o.status];
                  return (
                    <li key={o.id}>
                      <Link href={orderHref(o.id)} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-low">
                        <span className="font-mono text-sm font-semibold">{o.publicCode}</span>
                        <span className="min-w-0 flex-1 text-sm">
                          {o.buyerName} <span className="text-muted">· {o.buyerEmail}</span>
                          <span className="block text-xs text-muted">{o.event.title}</span>
                        </span>
                        <StatusPill tone={st.tone}>{st.label}</StatusPill>
                        <span className="tabular font-semibold">{fmtMoney(o.totalMinor, o.currency)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </Card>

      <div className="mb-6 grid gap-6 xl:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader eyebrow="Fila" title="Pedidos dos compradores" />
          {queue.length === 0 ? (
            <EmptyState title="Sem pedidos por decidir" description="Os compradores pedem reembolso na página do pedido, até ao início do evento." />
          ) : (
            <ul className="space-y-3">
              {queue.map((r) => (
                <RefundCard key={r.id} r={r} action={<ButtonLink href={orderHref(r.orderId)} variant="accent">Decidir</ButtonLink>} />
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader eyebrow="Processador" title="A precisar de atenção" />
          {attention.length === 0 ? (
            <EmptyState title="Tudo resolvido" description="Reembolsos falhados ou parados aparecem aqui para voltar a tentar." />
          ) : (
            <ul className="space-y-3">
              {attention.map((r) => (
                <RefundCard
                  key={r.id}
                  r={r}
                  action={
                    isRetryable(r, now) ? (
                      <RetryRefundButton refundId={r.id} />
                    ) : (
                      <span className="text-xs text-muted">À espera da confirmação do processador</span>
                    )
                  }
                />
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="p-0 sm:p-0">
        <div className="px-5 pt-5 sm:px-6 sm:pt-6">
          <CardHeader eyebrow="Histórico" title="Reembolsos concluídos e recusados" />
        </div>
        {history.length === 0 ? (
          <div className="px-5 pb-5 sm:px-6 sm:pb-6">
            <EmptyState title="Ainda sem histórico" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-sm">
              <thead className="bg-surface/80 text-left">
                <tr className="border-y border-divider">
                  <th scope="col" className="label-caps px-5 py-3">Pedido</th>
                  <th scope="col" className="label-caps px-5 py-3">Comprador</th>
                  <th scope="col" className="label-caps px-5 py-3">Origem</th>
                  <th scope="col" className="label-caps px-5 py-3">Decidido</th>
                  <th scope="col" className="label-caps px-5 py-3 text-right">Valor</th>
                  <th scope="col" className="label-caps px-5 py-3">Estado</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => {
                  const st = REFUND_STATUS[r.status];
                  return (
                    <tr key={r.id} className="border-b border-divider last:border-0 hover:bg-surface/70">
                      <td className="px-5 py-3">
                        <Link href={orderHref(r.orderId)} className="whitespace-nowrap font-mono text-xs font-semibold text-brand hover:underline">
                          {r.order.publicCode}
                        </Link>
                        <span className="block max-w-56 truncate text-xs text-muted">{r.event.title}</span>
                      </td>
                      <td className="px-5 py-3">{r.order.buyerName}</td>
                      <td className="px-5 py-3 text-xs">{r.source === "BUYER" ? "Comprador" : `Equipa · ${r.requestedBy?.name ?? "—"}`}</td>
                      <td className="tabular px-5 py-3 text-xs text-on-surface-variant">
                        {r.decidedAt ? formatInZone(r.decidedAt, r.event.timezone) : "—"}
                        {r.decidedBy && <span className="block text-muted">{r.decidedBy.name}</span>}
                      </td>
                      <td className="tabular whitespace-nowrap px-5 py-3 text-right font-semibold">{fmtMoney(r.amountMinor, r.currency as CurrencyCode)}</td>
                      <td className="px-5 py-3">
                        <StatusPill tone={st.tone}>{st.label}</StatusPill>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <nav className="flex items-center justify-end gap-2 px-5 py-4 text-sm" aria-label="Paginação">
            {page > 1 && <ButtonLink variant="secondary" href={`?p=${page - 1}`}>Anterior</ButtonLink>}
            <span className="text-muted">Página {page} de {pages}</span>
            {page < pages && <ButtonLink variant="secondary" href={`?p=${page + 1}`}>Seguinte</ButtonLink>}
          </nav>
        )}
      </Card>
    </>
  );
}

function RefundCard({ r, action }: { r: RefundListRow; action: React.ReactNode }) {
  const st = REFUND_STATUS[r.status];
  return (
    <li className="rounded-2xl border border-divider bg-surface-lowest p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Link href={orderHref(r.orderId)} className="font-mono text-sm font-semibold text-brand hover:underline">
              {r.order.publicCode}
            </Link>
            <StatusPill tone={st.tone}>{st.label}</StatusPill>
          </div>
          <p className="text-sm font-medium">{r.order.buyerName}</p>
          <p className="text-xs text-muted">
            {r.event.title} · {r._count.tickets > 0 ? `${fmtInt(r._count.tickets)} bilhete${r._count.tickets === 1 ? "" : "s"}` : "pagamento inteiro"} ·{" "}
            {formatInZone(r.createdAt, r.event.timezone)}
          </p>
        </div>
        <p className="tabular font-display text-xl font-bold">{fmtMoney(r.amountMinor, r.currency as CurrencyCode)}</p>
      </div>
      <p className="mt-2 line-clamp-2 text-sm text-on-surface-variant">“{r.reason}”</p>
      {r.failureReason && <p className="mt-1 text-xs font-medium text-danger-ink">{r.failureReason}</p>}
      <div className="mt-3">{action}</div>
    </li>
  );
}
