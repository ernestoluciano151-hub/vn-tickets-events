import { randomUUID } from "node:crypto";
import { ArrowUpRight, Banknote, Clock, Landmark, Lock, Wallet } from "lucide-react";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { getWallet, type OrgPayoutRow } from "@/modules/payments/application/payouts";
import { PAYOUT_HOLD_DAYS } from "@/modules/payments/domain/payouts";
import { getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import type { CurrencyCode } from "@/shared/domain/money";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtMoney, PAYOUT_STATUS } from "@/shared/ui/format";
import { Alert, Card, CardHeader, EmptyState, KpiCard, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { CancelPayoutButton, PayoutAccountForm, RequestPayoutForm } from "./forms";

export const metadata = { title: "Carteira" };

const CURRENCY_NAME: Record<CurrencyCode, string> = { AOA: "Kwanzas", EUR: "Euros" };

export default async function WalletPage() {
  const ctx = await requireAuth("finance.read");
  const { wallets, payouts, timezone } = await getWallet(db, ctx);
  const simulated = getPaymentsMode() === "mock";
  const now = new Date();
  const date = (d: Date) => formatInZone(d, timezone, { dateStyle: "medium", timeStyle: undefined });
  const dateTime = (d: Date) => formatInZone(d, timezone);
  const mayRequest = can(ctx, "finance.payout");
  const mayEditAccount = can(ctx, "finance.payout_account");

  return (
    <>
      <PageHeader
        eyebrow="Receita & acessos"
        title="Carteira"
        description={`Saldo das vendas, líquido de reembolsos. A receita de cada evento fica disponível ${PAYOUT_HOLD_DAYS} dias depois de o evento terminar; a plataforma aprova cada levantamento antes da transferência.`}
      />

      {simulated && (
        <div className="mb-6">
          <Alert tone="warning" title="Modo simulado">
            Os levantamentos são transferências simuladas. Nenhum dinheiro é movido.
          </Alert>
        </div>
      )}

      {wallets.map((w) => {
        const multi = wallets.length > 1;
        const cooling = w.cooldownEndsAt && w.cooldownEndsAt > now;
        return (
          <section key={w.currency} className="mb-8" aria-labelledby={`wallet-${w.currency}`}>
            {multi && (
              <h2 id={`wallet-${w.currency}`} className="mb-3 font-display text-lg font-semibold">
                {CURRENCY_NAME[w.currency]}
              </h2>
            )}
            {!multi && <h2 id={`wallet-${w.currency}`} className="sr-only">Saldo em {CURRENCY_NAME[w.currency]}</h2>}

            <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiCard
                label="Disponível para levantar"
                value={fmtMoney(w.availableMinor > 0n ? w.availableMinor : 0n, w.currency)}
                hint={w.reservedRefundsMinor > 0n ? `Descontados ${fmtMoney(w.reservedRefundsMinor, w.currency)} de reembolsos em curso` : "Receita de eventos já libertada"}
                icon={<Wallet className="h-5 w-5" />}
              />
              <KpiCard
                label="Retido"
                value={fmtMoney(w.heldMinor, w.currency)}
                hint={`Eventos por terminar ou terminados há menos de ${PAYOUT_HOLD_DAYS} dias`}
                icon={<Lock className="h-5 w-5" />}
              />
              <KpiCard
                label="Em levantamento"
                value={fmtMoney(w.openPayoutsMinor, w.currency)}
                hint="Pedido à espera de aprovação ou em transferência"
                icon={<Clock className="h-5 w-5" />}
              />
              <KpiCard
                label="Já transferido"
                value={fmtMoney(w.paidOutMinor, w.currency)}
                hint="Total de levantamentos pagos"
                icon={<ArrowUpRight className="h-5 w-5" />}
              />
            </div>

            {w.availableMinor < 0n && (
              <div className="mb-6">
                <Alert tone="danger" title="Saldo negativo">
                  Houve reembolsos depois de um levantamento: faltam {fmtMoney(-w.availableMinor, w.currency)}. As próximas vendas compensam este valor
                  antes de haver novo levantamento.
                </Alert>
              </div>
            )}

            <div className="grid gap-6 xl:grid-cols-[1fr_400px] [&>*]:min-w-0">
              <Card>
                <CardHeader eyebrow="Origem do saldo" title="Receita por evento" />
                {w.events.length === 0 ? (
                  <EmptyState title="Ainda sem vendas" description="A receita dos pedidos pagos aparece aqui, evento a evento." />
                ) : (
                  <div className="-mx-5 overflow-x-auto sm:-mx-6">
                    <table className="w-full min-w-[560px] text-sm">
                      <thead>
                        <tr className="border-b border-divider text-left text-xs uppercase tracking-wide text-muted">
                          <th className="px-5 py-2 font-semibold sm:px-6">Evento</th>
                          <th className="px-5 py-2 font-semibold">Disponibilidade</th>
                          <th className="px-5 py-2 text-right font-semibold sm:px-6">Líquido</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-divider">
                        {w.events.map((e) => (
                          <tr key={e.eventId}>
                            <td className="px-5 py-3 sm:px-6">
                              <span className="font-medium">{e.title}</span>
                              <span className="block text-xs text-muted">
                                {e.endsAt <= now ? "Terminou" : "Termina"} a {date(e.endsAt)}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              {e.releaseAt === null ? (
                                <StatusPill tone="danger">Evento cancelado — retido</StatusPill>
                              ) : e.released ? (
                                <StatusPill tone="success">Disponível desde {date(e.releaseAt)}</StatusPill>
                              ) : (
                                <StatusPill tone="warning">Retido até {date(e.releaseAt)}</StatusPill>
                              )}
                            </td>
                            <td className="tabular whitespace-nowrap px-5 py-3 text-right font-semibold sm:px-6">{fmtMoney(e.netMinor, w.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              <div className="space-y-6">
                <Card>
                  <CardHeader eyebrow="Levantamento" title="Transferir para o banco" />
                  {w.openPayout ? (
                    <OpenPayout p={w.openPayout} currency={w.currency} when={dateTime(w.openPayout.createdAt)} mayCancel={mayRequest} />
                  ) : !w.account ? (
                    <EmptyState
                      icon={<Landmark className="h-6 w-6" />}
                      title="Sem conta de destino"
                      description={mayEditAccount ? "Defina abaixo a conta bancária para onde a plataforma transfere." : "O organizador tem de definir a conta bancária de destino."}
                    />
                  ) : cooling ? (
                    <Alert tone="warning" title="Conta alterada recentemente">
                      Por segurança, os levantamentos ficam bloqueados até {dateTime(w.cooldownEndsAt!)}.
                    </Alert>
                  ) : w.availableMinor < w.minMinor ? (
                    <EmptyState
                      icon={<Banknote className="h-6 w-6" />}
                      title="Ainda sem valor para levantar"
                      description={`O levantamento mínimo é ${fmtMoney(w.minMinor, w.currency)}.`}
                    />
                  ) : mayRequest ? (
                    <RequestPayoutForm
                      currency={w.currency}
                      availableMinor={w.availableMinor.toString()}
                      minMinor={w.minMinor.toString()}
                      ibanMasked={w.account.ibanMasked}
                      idempotencyKey={randomUUID()}
                    />
                  ) : (
                    <p className="text-sm text-muted">Só o organizador e o responsável financeiro pedem levantamentos.</p>
                  )}
                </Card>

                <Card>
                  <CardHeader eyebrow="Destino" title="Conta bancária" />
                  {w.account && (
                    <dl className="mb-4 space-y-1 text-sm">
                      <div>
                        <dt className="sr-only">Titular</dt>
                        <dd className="font-medium">{w.account.holderName}</dd>
                      </div>
                      <div>
                        <dt className="sr-only">IBAN</dt>
                        <dd className="font-mono">{w.account.ibanMasked}</dd>
                      </div>
                      <div>
                        <dt className="sr-only">Última alteração</dt>
                        <dd className="text-xs text-muted">
                          Alterada por {w.account.updatedBy.name} a {dateTime(w.account.updatedAt)}
                        </dd>
                      </div>
                    </dl>
                  )}
                  {mayEditAccount ? (
                    w.account ? (
                      <details className="rounded-xl border border-divider bg-surface-lowest px-4 py-3">
                        <summary className="cursor-pointer text-sm font-semibold">Mudar conta</summary>
                        <div className="mt-3">
                          <PayoutAccountForm currency={w.currency} holderName={w.account.holderName} hasAccount />
                        </div>
                      </details>
                    ) : (
                      <PayoutAccountForm currency={w.currency} hasAccount={false} />
                    )
                  ) : (
                    !w.account && <p className="text-sm text-muted">Ainda não definida.</p>
                  )}
                </Card>
              </div>
            </div>
          </section>
        );
      })}

      <Card>
        <CardHeader eyebrow="Histórico" title="Levantamentos" />
        {payouts.length === 0 ? (
          <EmptyState title="Sem levantamentos" description="Os pedidos de levantamento e o seu estado aparecem aqui." />
        ) : (
          <div className="-mx-5 overflow-x-auto sm:-mx-6">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-divider text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-5 py-2 font-semibold sm:px-6">Pedido</th>
                  <th className="px-5 py-2 font-semibold">Destino</th>
                  <th className="px-5 py-2 font-semibold">Estado</th>
                  <th className="px-5 py-2 text-right font-semibold sm:px-6">Valor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {payouts.map((p) => {
                  const st = PAYOUT_STATUS[p.status];
                  return (
                    <tr key={p.id} className="align-top">
                      <td className="px-5 py-3 sm:px-6">
                        <span className="whitespace-nowrap">{dateTime(p.createdAt)}</span>
                        <span className="block text-xs text-muted">por {p.requestedBy.name}</span>
                      </td>
                      <td className="px-5 py-3">
                        <span className="font-mono text-xs">{p.ibanMasked}</span>
                        <span className="block text-xs text-muted">{p.destinationLabel}</span>
                      </td>
                      <td className="px-5 py-3">
                        <StatusPill tone={st.tone}>{st.label}</StatusPill>
                        <PayoutNote p={p} dateTime={dateTime} />
                      </td>
                      <td className="tabular whitespace-nowrap px-5 py-3 text-right font-semibold sm:px-6">
                        {fmtMoney(p.amountMinor, p.currency as CurrencyCode)}
                        {p.isSimulated && <span className="block text-xs font-normal text-muted">simulado</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function PayoutNote({ p, dateTime }: { p: OrgPayoutRow; dateTime: (d: Date) => string }) {
  const note =
    p.status === "PAID" && p.paidAt
      ? `Transferido a ${dateTime(p.paidAt)}`
      : p.status === "REJECTED"
        ? `Motivo: ${p.rejectionReason}`
        : p.status === "CANCELLED" && p.cancelledAt
          ? `Cancelado por ${p.cancelledBy?.name ?? "—"} a ${dateTime(p.cancelledAt)}`
          : p.status === "FAILED"
            ? "A transferência falhou. A plataforma vai tentar de novo ou contactar-vos."
            : null;
  return note ? <span className="mt-1 block max-w-xs text-xs text-muted">{note}</span> : null;
}

function OpenPayout({ p, currency, when, mayCancel }: { p: OrgPayoutRow; currency: CurrencyCode; when: string; mayCancel: boolean }) {
  const st = PAYOUT_STATUS[p.status];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-low px-4 py-3">
        <div>
          <p className="tabular font-display text-xl font-bold">{fmtMoney(p.amountMinor, currency)}</p>
          <p className="text-xs text-muted">
            Pedido a {when} para <span className="font-mono">{p.ibanMasked}</span>
          </p>
        </div>
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
      </div>
      <p className="text-sm text-on-surface-variant">
        {p.status === "REQUESTED"
          ? "À espera da aprovação da plataforma. Só pode haver um levantamento em curso por moeda."
          : p.status === "FAILED"
            ? "A transferência falhou. O valor continua reservado até a plataforma repetir ou recusar."
            : "A transferência está em curso."}
      </p>
      {mayCancel && p.status === "REQUESTED" && <CancelPayoutButton payoutId={p.id} />}
    </div>
  );
}
