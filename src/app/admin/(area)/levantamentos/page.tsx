import { AlertTriangle, ArrowUpRight, Inbox } from "lucide-react";
import Link from "next/link";
import { getPlatformPayouts, isPayoutRetryable, type PlatformPayoutRow } from "@/modules/payments/application/payouts";
import { getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import type { CurrencyCode } from "@/shared/domain/money";
import { db } from "@/shared/infrastructure/db";
import { fmtInt, fmtMoney, PAYOUT_STATUS } from "@/shared/ui/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, KpiCard, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { requirePlatform } from "../../platform-session";
import { DecidePayoutForms, RetryPayoutButton } from "./forms";

export const metadata = { title: "Levantamentos · Plataforma" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" });

type Props = { searchParams: Promise<{ p?: string; feito?: string }> };

const RESULT: Record<string, { tone: "success" | "warning" | "danger"; text: string }> = {
  paid: { tone: "success", text: "Transferência confirmada. O levantamento ficou registado no ledger da organização." },
  processing: { tone: "warning", text: "Transferência enviada. Aguarda a confirmação do banco." },
  failed: { tone: "danger", text: "A transferência falhou. Veja o motivo em “A precisar de atenção” e tente novamente ou recuse." },
  rejected: { tone: "success", text: "Levantamento recusado. A organização vê o motivo na carteira e o saldo voltou a ficar disponível." },
};

export default async function PlatformPayoutsPage({ searchParams }: Props) {
  const { actor } = await requirePlatform("/admin/levantamentos");
  const { p, feito } = await searchParams;
  const result = feito ? RESULT[feito] : undefined;
  const { queue, attention, history, totals, page, pages } = await getPlatformPayouts(db, actor, { page: Number.parseInt(p ?? "1", 10) || 1 });
  const simulated = getPaymentsMode() === "mock";
  const now = new Date();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Plataforma"
        title="Levantamentos"
        description="Pedidos das organizações para transferir o saldo da carteira. Confirme o saldo disponível antes de aprovar; a transferência só é lançada no ledger quando o banco a confirma. Horas de Lisboa."
      />

      {result && (
        <div role="status">
          <Alert tone={result.tone}>{result.text}</Alert>
        </div>
      )}

      {simulated && (
        <Alert tone="warning" title="Modo simulado">
          As transferências são simuladas e nenhum dinheiro é movido. Levantamentos reais exigem um provider bancário contratado.
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard label="Por decidir" value={fmtInt(queue.length)} icon={<Inbox className="h-4 w-4" />} hint="Pedidos das organizações" />
        <KpiCard label="A precisar de atenção" value={fmtInt(attention.length)} icon={<AlertTriangle className="h-4 w-4" />} hint="Falhados ou em transferência" />
        <KpiCard
          label="Transferido"
          value={
            totals.length === 0
              ? "—"
              : totals.map((t) => (
                  <span key={t.currency} className="block">
                    {fmtMoney(t.amountMinor, t.currency)}
                  </span>
                ))
          }
          icon={<ArrowUpRight className="h-4 w-4" />}
          hint={(() => {
            const n = totals.reduce((a, t) => a + t.count, 0);
            return `${fmtInt(n)} ${n === 1 ? "levantamento pago" : "levantamentos pagos"}`;
          })()}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader eyebrow="Fila" title="Por decidir" />
          {queue.length === 0 ? (
            <EmptyState title="Sem pedidos" description="Os pedidos de levantamento das organizações aparecem aqui." />
          ) : (
            <ul className="space-y-3">
              {queue.map((r) => {
                const currency = r.currency as CurrencyCode;
                const covered = r.amountMinor <= r.availableMinor;
                return (
                  <PayoutCard key={r.id} r={r}>
                    <p className={`text-xs ${covered ? "text-muted" : "font-medium text-danger-ink"}`}>
                      Disponível sem este pedido: {fmtMoney(r.availableMinor, currency)}
                      {!covered && " — não cobre o pedido"}
                    </p>
                    {r.organization.status === "SUSPENDED" && <p className="text-xs font-medium text-danger-ink">Organização suspensa.</p>}
                    <DecidePayoutForms
                      payoutId={r.id}
                      summary={`${fmtMoney(r.amountMinor, currency)} para ${r.ibanMasked} (${r.organization.name})`}
                      canApprove={covered && r.organization.status !== "SUSPENDED"}
                    />
                  </PayoutCard>
                );
              })}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader eyebrow="Banco" title="A precisar de atenção" />
          {attention.length === 0 ? (
            <EmptyState title="Tudo resolvido" description="Transferências falhadas ou paradas aparecem aqui." />
          ) : (
            <ul className="space-y-3">
              {attention.map((r) => (
                <PayoutCard key={r.id} r={r}>
                  {r.failureReason && <p className="text-xs text-danger-ink">Motivo: {r.failureReason}</p>}
                  {isPayoutRetryable(r, now) ? (
                    <RetryPayoutButton payoutId={r.id} />
                  ) : (
                    <p className="text-xs text-muted">À espera da confirmação do banco.</p>
                  )}
                  {r.status === "FAILED" && <DecidePayoutForms payoutId={r.id} summary="" canApprove={false} />}
                </PayoutCard>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Histórico" title="Levantamentos concluídos, recusados e cancelados" />
        {history.length === 0 ? (
          <EmptyState title="Sem histórico" description="Ainda não há levantamentos terminados." />
        ) : (
          <>
            <div className="-mx-5 overflow-x-auto sm:-mx-6">
              <table className="w-full min-w-[760px] text-sm">
                <thead>
                  <tr className="border-b border-divider text-left text-xs uppercase tracking-wide text-muted">
                    <th className="px-5 py-2 font-semibold sm:px-6">Organização</th>
                    <th className="px-5 py-2 font-semibold">Destino</th>
                    <th className="px-5 py-2 font-semibold">Estado</th>
                    <th className="px-5 py-2 font-semibold">Decidido</th>
                    <th className="px-5 py-2 text-right font-semibold sm:px-6">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {history.map((r) => {
                    const st = PAYOUT_STATUS[r.status];
                    return (
                      <tr key={r.id} className="align-top">
                        <td className="px-5 py-3 sm:px-6">
                          <Link href={`/admin/organizacoes/${r.organization.id}`} className="font-medium text-brand hover:underline">
                            {r.organization.name}
                          </Link>
                          <span className="block text-xs text-muted">Pedido a {dateTime.format(r.createdAt)}</span>
                        </td>
                        <td className="px-5 py-3">
                          <span className="font-mono text-xs">{r.ibanMasked}</span>
                          <span className="block text-xs text-muted">{r.destinationLabel}</span>
                        </td>
                        <td className="px-5 py-3">
                          <StatusPill tone={st.tone}>{st.label}</StatusPill>
                          {r.rejectionReason && <span className="mt-1 block max-w-xs text-xs text-muted">Motivo: {r.rejectionReason}</span>}
                          {r.providerReference && <span className="mt-1 block font-mono text-xs text-muted">{r.providerReference}</span>}
                        </td>
                        <td className="px-5 py-3 text-xs text-muted">
                          {r.decidedAt ? dateTime.format(r.decidedAt) : r.cancelledAt ? `Cancelado a ${dateTime.format(r.cancelledAt)}` : "—"}
                          {r.decidedBy && <span className="block">{r.decidedBy.email}</span>}
                        </td>
                        <td className="tabular whitespace-nowrap px-5 py-3 text-right font-semibold sm:px-6">
                          {fmtMoney(r.amountMinor, r.currency as CurrencyCode)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Páginas do histórico">
                {page > 1 ? <ButtonLink href={`/admin/levantamentos?p=${page - 1}`} variant="secondary">Anterior</ButtonLink> : <span />}
                <span className="text-muted">Página {page} de {pages}</span>
                {page < pages ? <ButtonLink href={`/admin/levantamentos?p=${page + 1}`} variant="secondary">Seguinte</ButtonLink> : <span />}
              </nav>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function PayoutCard({ r, children }: { r: PlatformPayoutRow; children: React.ReactNode }) {
  const st = PAYOUT_STATUS[r.status];
  return (
    <li className="space-y-3 rounded-xl border border-divider bg-surface-lowest p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/admin/organizacoes/${r.organization.id}`} className="font-semibold text-brand hover:underline">
            {r.organization.name}
          </Link>
          <p className="text-xs text-muted">
            {r.destinationLabel} · <span className="font-mono">{r.ibanMasked}</span>
          </p>
          <p className="text-xs text-muted">
            Pedido por {r.requestedBy.name} a {dateTime.format(r.createdAt)}
          </p>
        </div>
        <div className="text-right">
          <p className="tabular font-display text-lg font-bold">{fmtMoney(r.amountMinor, r.currency as CurrencyCode)}</p>
          <StatusPill tone={st.tone}>{st.label}</StatusPill>
        </div>
      </div>
      {children}
    </li>
  );
}
