import { Banknote, DoorOpen, ExternalLink, Gauge, ScanLine, Ticket, TicketPercent, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getEventMetrics } from "@/modules/checkin/application/event-metrics";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { isAppError } from "@/shared/domain/errors";
import { formatDateRange, formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { BATCH_STATUS, CHECKIN_RESULT, EVENT_STATUS, fmtInt, fmtMoney } from "@/shared/ui/format";
import { Alert, ButtonLink, Card, CardHeader, EmptyState, KpiCard, PageHeader, ProgressBar, StatusPill } from "@/shared/ui/primitives";
import { LiveRefresh } from "../../live-refresh";
import { BatchStatusButtons, CreateBatchForm, CreateGateForm, PublishButton } from "../forms";

export const metadata = { title: "Evento" };

export default async function EventDashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth("dashboard.read");
  const { id } = await params;
  let m;
  try {
    m = await getEventMetrics(db, ctx, id);
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { event } = m;
  const st = EVENT_STATUS[event.status];
  const allocated = m.batches.filter((b) => b.status !== "CLOSED").reduce((a, b) => a + b.quantityTotal, 0);
  const sold = m.batches.reduce((a, b) => a + b.quantitySold, 0);
  const canWrite = can(ctx, "event.write");

  return (
    <>
      <PageHeader
        eyebrow="Visão geral do evento"
        title={event.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone={st.tone}>{st.label}</StatusPill>
            <LiveRefresh eventId={event.id} />
            <span>{formatDateRange(event.startsAt, event.endsAt, event.timezone)}</span>
            <span aria-hidden>·</span>
            <span>
              {event.venueName}, {event.city}
            </span>
          </span>
        }
        actions={
          <>
            {event.status === "PUBLISHED" && (
              <ButtonLink href={`/e/${event.slug}`} variant="secondary" target="_blank">
                <ExternalLink className="h-4 w-4" aria-hidden /> Ver na bilheteira
              </ButtonLink>
            )}
            {can(ctx, "attendee.read") && (
              <ButtonLink href={`/app/eventos/${event.id}/participantes`} variant="secondary">
                <Users className="h-4 w-4" aria-hidden /> Participantes
              </ButtonLink>
            )}
            {(can(ctx, "batch.write") || can(ctx, "finance.read")) && (
              <ButtonLink href={`/app/eventos/${event.id}/cupoes`} variant="secondary">
                <TicketPercent className="h-4 w-4" aria-hidden /> Cupões
              </ButtonLink>
            )}
            {can(ctx, "checkin.perform") && event.status === "PUBLISHED" && (
              <ButtonLink href={`/app/checkin?evento=${event.id}`} variant="accent">
                <ScanLine className="h-4 w-4" aria-hidden /> Terminal check-in
              </ButtonLink>
            )}
            {canWrite && event.status === "DRAFT" && <PublishButton eventId={event.id} />}
          </>
        }
      />

      {m.offlineConflicts > 0 && (
        <div className="mb-6">
          <Alert tone="danger" title={`${fmtInt(m.offlineConflicts)} conflito(s) de check-in offline`}>
            Entradas aceites por terminais sem rede foram recusadas pelo servidor na sincronização (bilhete já usado noutra
            portaria, reembolsado ou cancelado). Verifique os registos marcados como &quot;Conflito offline&quot;.
          </Alert>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Bilhetes emitidos"
          value={
            <>
              {fmtInt(m.issued)} <span className="text-base font-medium text-muted">/ {fmtInt(event.capacity)}</span>
            </>
          }
          progress={(m.issued / event.capacity) * 100}
          hint={`Ocupação do recinto ${((m.issued / event.capacity) * 100).toFixed(1)}%`}
          icon={<Ticket className="h-5 w-5" />}
        />
        <KpiCard
          label="Receita líquida confirmada"
          value={fmtMoney(m.revenueMinor, event.currency)}
          hint={`${fmtInt(m.paidOrders)} pedidos pagos · ${fmtInt(m.pendingOrders)} pendentes${
            m.refunds > 0 ? ` · ${fmtMoney(m.refundedMinor, event.currency)} reembolsados` : ""
          }`}
          icon={<Banknote className="h-5 w-5" />}
        />
        <KpiCard
          label="Entradas validadas"
          value={fmtInt(m.checkedIn)}
          progress={m.issued ? (m.checkedIn / m.issued) * 100 : 0}
          hint={`${fmtInt(m.issued - m.checkedIn)} por validar · ${fmtInt(m.rejected)} leituras recusadas`}
          icon={<DoorOpen className="h-5 w-5" />}
        />
        <KpiCard
          label="Latência de validação (24h)"
          value={m.latency.p95 !== null ? `${Math.round(m.latency.p95)} ms` : "—"}
          hint={m.latency.p50 !== null ? `p50 ${Math.round(m.latency.p50)} ms · medido no servidor` : "Sem leituras nas últimas 24h"}
          icon={<Gauge className="h-5 w-5" />}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Card>
            <CardHeader
              eyebrow="Bilhetes & receitas"
              title="Lotes de bilhetes"
              actions={<span className="text-xs text-muted">Alocado {fmtInt(allocated)} de {fmtInt(event.capacity)} lugares · {fmtInt(sold)} vendidos</span>}
            />
            {m.batches.length === 0 ? (
              <EmptyState title="Sem lotes" description="Adicione o primeiro lote para começar a vender." />
            ) : (
              <ul className="space-y-3">
                {m.batches.map((b, i) => {
                  const bs = BATCH_STATUS[b.status];
                  const pct = b.quantityTotal ? (b.quantitySold / b.quantityTotal) * 100 : 0;
                  return (
                    <li key={b.id} className="rounded-2xl border border-divider bg-surface-lowest p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="mb-1 flex items-center gap-2">
                            <span className="rounded-md bg-surface-container px-2 py-0.5 text-[11px] font-bold uppercase text-on-surface-variant">
                              Lote {String(i + 1).padStart(2, "0")}
                            </span>
                            <StatusPill tone={bs.tone}>{bs.label}</StatusPill>
                          </div>
                          <p className="font-semibold">{b.name}</p>
                          {b.description && <p className="text-sm text-on-surface-variant">{b.description}</p>}
                        </div>
                        <div className="text-right">
                          <p className="tabular font-display text-xl font-bold">{fmtMoney(b.priceMinor, b.currency)}</p>
                          <p className="tabular text-xs text-muted">Receita: {fmtMoney(b.priceMinor * BigInt(b.quantitySold), b.currency)}</p>
                        </div>
                      </div>
                      <div className="mt-3 space-y-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="text-muted">
                            {fmtInt(b.quantitySold)} vendidos · {fmtInt(b.quantityReserved)} reservados · {fmtInt(b.quantityTotal)} total
                          </span>
                          <span className="tabular font-semibold">{pct.toFixed(0)}%</span>
                        </div>
                        <ProgressBar value={pct} tone={pct >= 90 ? "danger" : "brand"} label={`Vendas do lote ${b.name}`} />
                      </div>
                      {can(ctx, "batch.write") && (
                        <div className="mt-3">
                          <BatchStatusButtons eventId={event.id} batchId={b.id} status={b.status} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {can(ctx, "batch.write") && event.status !== "CANCELLED" && event.status !== "ENDED" && (
              <details className="mt-5 rounded-2xl border border-dashed border-outline-variant p-4">
                <summary className="cursor-pointer font-semibold text-brand">Adicionar novo lote</summary>
                <div className="mt-4">
                  <CreateBatchForm eventId={event.id} currency={event.currency} />
                </div>
              </details>
            )}
          </Card>

          <Card>
            <CardHeader eyebrow="Feed em direto" title="Últimas leituras na portaria" actions={<span className="text-xs text-muted">Atualização automática</span>} />
            {m.recent.length === 0 ? (
              <EmptyState title="Ainda sem leituras" description="As validações feitas no terminal de check-in aparecem aqui." />
            ) : (
              <div className="-mx-5 overflow-x-auto sm:-mx-6">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-y border-divider bg-surface/80 text-left">
                      <th scope="col" className="label-caps px-5 py-2.5">Hora</th>
                      <th scope="col" className="label-caps px-5 py-2.5">Participante</th>
                      <th scope="col" className="label-caps px-5 py-2.5">Portaria</th>
                      <th scope="col" className="label-caps px-5 py-2.5">Resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.recent.map((r) => {
                      const conflict = r.localResult === "ACCEPTED" && r.result !== "ACCEPTED";
                      const res = conflict ? { tone: "danger" as const, label: "Conflito offline" } : CHECKIN_RESULT[r.result];
                      return (
                        <tr key={r.id} className="border-b border-divider last:border-0">
                          <td className="tabular px-5 py-3 font-mono text-xs">
                            {formatInZone(r.scannedAt ?? r.createdAt, event.timezone, { dateStyle: undefined, timeStyle: "medium" })}
                            {r.source === "OFFLINE_PROVISIONAL" && (
                              <span className="ml-2 rounded-full bg-warning-bg px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-warning-ink">
                                Offline
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3">
                            {r.ticket ? (
                              <>
                                <p className="font-medium">{r.ticket.holderName}</p>
                                <p className="text-xs text-muted">
                                  {r.ticket.batch.name} · {r.ticket.publicCode}
                                </p>
                              </>
                            ) : (
                              <span className="text-muted">Bilhete não identificado</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-on-surface-variant">{r.gate?.name ?? "—"}</td>
                          <td className="px-5 py-3">
                            <StatusPill tone={res.tone}>{res.label}</StatusPill>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader eyebrow="Controlo de acesso" title="Afluência por portaria" />
            {m.gates.length === 0 ? (
              <p className="mb-4 text-sm text-on-surface-variant">Crie portarias para distribuir operadores e medir a afluência.</p>
            ) : (
              <ul className="mb-4 space-y-3">
                {m.gates.map((g) => (
                  <li key={g.id} className="rounded-xl bg-surface-low/80 p-3">
                    <div className="mb-1.5 flex justify-between gap-2 text-sm">
                      <span className="font-semibold">{g.name}</span>
                      <span className="tabular text-brand">{fmtInt(g.accepted)}</span>
                    </div>
                    <ProgressBar value={m.checkedIn ? (g.accepted / m.checkedIn) * 100 : 0} label={`Entradas na ${g.name}`} />
                  </li>
                ))}
              </ul>
            )}
            {can(ctx, "gate.manage") && <CreateGateForm eventId={event.id} />}
          </Card>
          <Card>
            <CardHeader eyebrow="Configuração" title="Detalhes" />
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-2"><dt className="text-muted">Moeda</dt><dd className="font-medium">{event.currency}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Fuso horário</dt><dd className="font-medium">{event.timezone}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Endereço público</dt><dd className="truncate font-mono text-xs">/e/{event.slug}</dd></div>
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}
