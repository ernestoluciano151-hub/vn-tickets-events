import { Search } from "lucide-react";
import Link from "next/link";
import { listOrganizations, ORG_STATUS_FILTERS } from "@/modules/platform/application/admin";
import { entitlementsFor } from "@/modules/subscriptions/application/subscriptions";
import { db } from "@/shared/infrastructure/db";
import { Button, Card, EmptyState, Input, PageHeader, Select } from "@/shared/ui/primitives";
import { requirePlatform } from "../../platform-session";
import { OrgStatusPill, PlanPill, STATUS_LABEL } from "../status";

export const metadata = { title: "Organizações · Plataforma" };

const date = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short" });

export default async function OrganizationsPage({ searchParams }: { searchParams: Promise<{ q?: string; estado?: string }> }) {
  await requirePlatform("/admin/organizacoes");
  const { q, estado } = await searchParams;
  const orgs = await listOrganizations(db, { q, status: estado });
  const plans = await entitlementsFor(db, orgs.map((o) => o.id));
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Plataforma" title="Organizações" description="Até 200 resultados, mais recentes primeiro." />
      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" role="search">
        <div className="flex-1">
          <label htmlFor="q" className="sr-only">Pesquisar</label>
          <Input id="q" name="q" placeholder="Nome ou identificador" defaultValue={q ?? ""} maxLength={100} />
        </div>
        <div className="sm:w-56">
          <label htmlFor="estado" className="sr-only">Estado</label>
          <Select id="estado" name="estado" defaultValue={estado ?? ""}>
            <option value="">Todos os estados</option>
            {ORG_STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="secondary">
          <Search className="h-4 w-4" aria-hidden /> Filtrar
        </Button>
      </form>
      <Card className="p-0 sm:p-0">
        {orgs.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Nenhuma organização encontrada" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-divider text-left">
                  <th scope="col" className="label-caps px-5 py-3">Organização</th>
                  <th scope="col" className="label-caps px-3 py-3">País</th>
                  <th scope="col" className="label-caps px-3 py-3">Estado</th>
                  <th scope="col" className="label-caps px-3 py-3">Plano</th>
                  <th scope="col" className="label-caps px-3 py-3 text-right">Membros</th>
                  <th scope="col" className="label-caps px-3 py-3 text-right">Eventos</th>
                  <th scope="col" className="label-caps px-5 py-3">Criada</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {orgs.map((o) => (
                  <tr key={o.id} className="hover:bg-surface-low/60">
                    <td className="px-5 py-3">
                      <Link href={`/admin/organizacoes/${o.id}`} className="font-semibold text-brand hover:underline">{o.name}</Link>
                      <p className="text-xs text-muted">{o.slug}</p>
                    </td>
                    <td className="px-3 py-3">{o.country}</td>
                    <td className="whitespace-nowrap px-3 py-3"><OrgStatusPill status={o.status} /></td>
                    <td className="whitespace-nowrap px-3 py-3"><PlanPill ent={plans.get(o.id)} /></td>
                    <td className="px-3 py-3 text-right tabular">{o._count.memberships}</td>
                    <td className="px-3 py-3 text-right tabular">{o._count.events}</td>
                    <td className="px-5 py-3 tabular">{date.format(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
