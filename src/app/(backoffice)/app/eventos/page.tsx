import { CalendarPlus } from "lucide-react";
import Link from "next/link";
import { listEventsForOrg } from "@/modules/events/application/events";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { formatDateRange } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { EVENT_STATUS, fmtInt } from "@/shared/ui/format";
import { ButtonLink, EmptyState, PageHeader, StatusPill } from "@/shared/ui/primitives";

export const metadata = { title: "Eventos" };

export default async function EventsPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const ctx = await requireAuth("event.read");
  const page = Math.max(1, Number.parseInt((await searchParams).p ?? "1", 10) || 1);
  const { items, total, take } = await listEventsForOrg(db, ctx, { take: 20, skip: (page - 1) * 20 });
  const pages = Math.max(1, Math.ceil(total / take));
  return (
    <>
      <PageHeader
        eyebrow="Criar & gerir eventos"
        title="Eventos"
        actions={
          can(ctx, "event.write") && (
            <ButtonLink href="/app/eventos/novo" variant="accent">
              <CalendarPlus className="h-4 w-4" aria-hidden /> Criar evento
            </ButtonLink>
          )
        }
      />
      {items.length === 0 ? (
        <EmptyState title="Sem eventos" description="Crie o primeiro evento da organização." />
      ) : (
        <div className="glass overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-surface/80 text-left">
              <tr className="border-b border-divider">
                <th scope="col" className="label-caps px-5 py-3">Evento</th>
                <th scope="col" className="label-caps px-5 py-3">Datas</th>
                <th scope="col" className="label-caps px-5 py-3 text-right">Vendidos</th>
                <th scope="col" className="label-caps px-5 py-3">Estado</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const st = EVENT_STATUS[e.status];
                const sold = e.batches.reduce((a, b) => a + b.quantitySold, 0);
                const totalQ = e.batches.reduce((a, b) => a + b.quantityTotal, 0);
                return (
                  <tr key={e.id} className="border-b border-divider last:border-0 hover:bg-surface/70">
                    <td className="px-5 py-3.5">
                      <Link href={`/app/eventos/${e.id}`} className="font-semibold text-on-surface hover:text-brand">
                        {e.title}
                      </Link>
                      <p className="text-xs text-muted">{e.venueName}, {e.city}</p>
                    </td>
                    <td className="px-5 py-3.5 text-on-surface-variant">{formatDateRange(e.startsAt, e.endsAt, e.timezone)}</td>
                    <td className="tabular px-5 py-3.5 text-right">{fmtInt(sold)} / {fmtInt(totalQ)}</td>
                    <td className="px-5 py-3.5"><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center justify-end gap-2 text-sm" aria-label="Paginação">
          {page > 1 && <ButtonLink variant="secondary" href={`/app/eventos?p=${page - 1}`}>Anterior</ButtonLink>}
          <span className="text-muted">Página {page} de {pages}</span>
          {page < pages && <ButtonLink variant="secondary" href={`/app/eventos?p=${page + 1}`}>Seguinte</ButtonLink>}
        </nav>
      )}
    </>
  );
}
