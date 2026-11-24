import { CalendarPlus, CalendarDays, Ticket } from "lucide-react";
import Link from "next/link";
import { listEventsForOrg } from "@/modules/events/application/events";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { formatDateRange } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { EVENT_STATUS, fmtInt } from "@/shared/ui/format";
import { ButtonLink, EmptyState, KpiCard, PageHeader, ProgressBar, StatusPill } from "@/shared/ui/primitives";

export const metadata = { title: "Visão Geral" };

export default async function OverviewPage() {
  const ctx = await requireAuth("event.read");
  const { items } = await listEventsForOrg(db, ctx, { take: 50 });
  const [ticketsIssued, checkedIn] = await Promise.all([
    db.ticket.count({ where: { organizationId: ctx.organizationId, status: { in: ["VALID", "CHECKED_IN"] } } }),
    db.ticket.count({ where: { organizationId: ctx.organizationId, status: "CHECKED_IN" } }),
  ]);
  const published = items.filter((e) => e.status === "PUBLISHED").length;

  return (
    <>
      <PageHeader
        eyebrow="Visão geral"
        title={`Olá, ${ctx.userName.split(" ")[0]}`}
        description="Resumo operacional da organização. Selecione um evento para ver métricas detalhadas."
        actions={
          can(ctx, "event.write") && (
            <ButtonLink href="/app/eventos/novo" variant="accent">
              <CalendarPlus className="h-4 w-4" aria-hidden /> Criar evento
            </ButtonLink>
          )
        }
      />
      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <KpiCard label="Eventos publicados" value={fmtInt(published)} hint={`${fmtInt(items.length)} no total`} icon={<CalendarDays className="h-5 w-5" />} />
        <KpiCard label="Bilhetes emitidos" value={fmtInt(ticketsIssued)} icon={<Ticket className="h-5 w-5" />} />
        <KpiCard
          label="Entradas validadas"
          value={fmtInt(checkedIn)}
          progress={ticketsIssued ? (checkedIn / ticketsIssued) * 100 : 0}
          hint={ticketsIssued ? `${((checkedIn / ticketsIssued) * 100).toFixed(1)}% de presença` : "Sem bilhetes emitidos"}
        />
      </div>

      <h2 className="mb-3 text-lg font-semibold">Eventos</h2>
      {items.length === 0 ? (
        <EmptyState
          icon={<CalendarDays className="h-8 w-8" />}
          title="Ainda não criou nenhum evento"
          description="Crie o primeiro evento, configure os lotes de bilhetes e publique-o na bilheteira."
          action={can(ctx, "event.write") && <ButtonLink href="/app/eventos/novo">Criar evento</ButtonLink>}
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((e) => {
            const total = e.batches.reduce((a, b) => a + b.quantityTotal, 0);
            const sold = e.batches.reduce((a, b) => a + b.quantitySold, 0);
            const st = EVENT_STATUS[e.status];
            return (
              <li key={e.id}>
                <Link href={`/app/eventos/${e.id}`} className="glass block space-y-3 p-5 hover:shadow-[var(--shadow-lift)]">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold leading-snug">{e.title}</h3>
                    <StatusPill tone={st.tone}>{st.label}</StatusPill>
                  </div>
                  <p className="text-sm text-on-surface-variant">{formatDateRange(e.startsAt, e.endsAt, e.timezone)}</p>
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs text-muted">
                      <span>Vendidos</span>
                      <span className="tabular font-semibold text-on-surface">
                        {fmtInt(sold)} / {fmtInt(total)}
                      </span>
                    </div>
                    <ProgressBar value={total ? (sold / total) * 100 : 0} label={`Vendas de ${e.title}`} />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
