import { Search } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/modules/identity/domain/auth-context";
import { listAttendees } from "@/modules/checkin/application/event-metrics";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { isAppError } from "@/shared/domain/errors";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtInt, TICKET_STATUS } from "@/shared/ui/format";
import { Button, ButtonLink, EmptyState, Input, PageHeader, StatusPill } from "@/shared/ui/primitives";

export const metadata = { title: "Participantes" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; p?: string }> };

export default async function AttendeesPage({ params, searchParams }: Props) {
  const ctx = await requireAuth("attendee.read");
  const { id } = await params;
  const { q, p } = await searchParams;
  let data;
  try {
    data = await listAttendees(db, ctx, id, { query: q, page: Number.parseInt(p ?? "1", 10) || 1 });
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { event, items, total, page, pages } = data;
  const canSeeOrders = can(ctx, "order.read");
  const qs = (n: number) => `?${new URLSearchParams({ ...(q ? { q } : {}), p: String(n) })}`;

  return (
    <>
      <PageHeader
        eyebrow={event.title}
        title="Participantes & credenciais"
        description={`${fmtInt(total)} bilhetes encontrados`}
        actions={<ButtonLink href={`/app/eventos/${event.id}`} variant="secondary">Voltar ao evento</ButtonLink>}
      />
      <form className="mb-4 flex max-w-xl gap-2" role="search">
        <label htmlFor="q" className="sr-only">Pesquisar participantes</label>
        <Input id="q" name="q" defaultValue={q} placeholder="Nome, email ou código do bilhete" />
        <Button type="submit" variant="secondary" aria-label="Pesquisar">
          <Search className="h-4 w-4" aria-hidden />
        </Button>
      </form>
      {items.length === 0 ? (
        <EmptyState title={q ? "Sem resultados" : "Ainda não há participantes"} description={q ? "Experimente outro termo de pesquisa." : "Os bilhetes aparecem aqui após confirmação de pagamento."} />
      ) : (
        <div className="glass overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-surface/80 text-left">
              <tr className="border-b border-divider">
                <th scope="col" className="label-caps px-5 py-3">Participante</th>
                <th scope="col" className="label-caps px-5 py-3">Lote</th>
                <th scope="col" className="label-caps px-5 py-3">Bilhete / Pedido</th>
                <th scope="col" className="label-caps px-5 py-3">Entrada</th>
                <th scope="col" className="label-caps px-5 py-3">Estado</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => {
                const st = TICKET_STATUS[t.status];
                return (
                  <tr key={t.id} className="border-b border-divider last:border-0 hover:bg-surface/70">
                    <td className="px-5 py-3">
                      <p className="font-medium">{t.holderName}</p>
                      <p className="text-xs text-muted">{t.holderEmail}</p>
                    </td>
                    <td className="px-5 py-3">{t.batch.name}</td>
                    <td className="px-5 py-3 font-mono text-xs">
                      {t.publicCode}
                      <br />
                      {canSeeOrders ? (
                        <Link href={`/app/reembolsos/pedido/${t.orderId}`} className="text-brand hover:underline">
                          {t.order.publicCode}
                        </Link>
                      ) : (
                        <span className="text-muted">{t.order.publicCode}</span>
                      )}
                    </td>
                    <td className="tabular px-5 py-3 text-xs text-on-surface-variant">
                      {t.checkedInAt ? formatInZone(t.checkedInAt, event.timezone) : "—"}
                    </td>
                    <td className="px-5 py-3"><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center justify-end gap-2 text-sm" aria-label="Paginação">
          {page > 1 && <ButtonLink variant="secondary" href={qs(page - 1)}>Anterior</ButtonLink>}
          <span className="text-muted">Página {page} de {pages}</span>
          {page < pages && <ButtonLink variant="secondary" href={qs(page + 1)}>Seguinte</ButtonLink>}
        </nav>
      )}
    </>
  );
}
