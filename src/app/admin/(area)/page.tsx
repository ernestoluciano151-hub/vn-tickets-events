import { Banknote, Building2, CalendarCheck, KeyRound, ShieldHalf, ShoppingBag, Users } from "lucide-react";
import Link from "next/link";
import { countPayoutsAwaitingPlatform } from "@/modules/payments/application/payouts";
import { platformOverview } from "@/modules/platform/application/admin";
import { db } from "@/shared/infrastructure/db";
import { Card, CardHeader, KpiCard, PageHeader } from "@/shared/ui/primitives";
import { requirePlatform } from "../platform-session";

export const metadata = { title: "Plataforma" };

const n = new Intl.NumberFormat("pt-PT");

export default async function PlatformOverviewPage() {
  await requirePlatform("/admin");
  const [o, payoutsWaiting] = await Promise.all([platformOverview(db), countPayoutsAwaitingPlatform(db)]);
  const totalOrgs = o.organizations.trial + o.organizations.active + o.organizations.suspended;
  const mfaPct = o.users ? Math.round((o.usersWithMfa / o.users) * 100) : 0;
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Plataforma"
        title="Visão geral"
        description="Indicadores agregados. A área de plataforma não mostra dados de participantes, pedidos individuais nem pagamentos dos compradores."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KpiCard
          label="Organizações"
          value={n.format(totalOrgs)}
          icon={<Building2 className="h-4 w-4" />}
          hint={`${n.format(o.organizations.trial)} em período experimental · ${n.format(o.organizations.active)} ativas · ${n.format(o.organizations.suspended)} suspensas`}
        />
        <KpiCard label="Novas organizações (30 dias)" value={n.format(o.newOrgs30d)} icon={<Building2 className="h-4 w-4" />} />
        <KpiCard label="Eventos publicados" value={n.format(o.eventsPublished)} icon={<CalendarCheck className="h-4 w-4" />} />
        <KpiCard label="Pedidos pagos (30 dias)" value={n.format(o.paidOrders30d)} icon={<ShoppingBag className="h-4 w-4" />} />
        <KpiCard label="Utilizadores" value={n.format(o.users)} icon={<Users className="h-4 w-4" />} />
        <KpiCard
          label="Levantamentos por decidir"
          value={n.format(payoutsWaiting)}
          icon={<Banknote className="h-4 w-4" />}
          hint="Pedidos novos e transferências falhadas"
        />
        <KpiCard
          label="Utilizadores com 2FA"
          value={`${mfaPct}%`}
          progress={mfaPct}
          icon={<KeyRound className="h-4 w-4" />}
          hint={`${n.format(o.usersWithMfa)} de ${n.format(o.users)} · ${n.format(o.superAdmins)} super-admin`}
        />
      </div>
      <Card>
        <CardHeader eyebrow="Controlo" title="Ações disponíveis" />
        <ul className="grid gap-3 text-sm sm:grid-cols-2">
          <li className="flex gap-3 rounded-xl bg-surface-low p-4">
            <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <span>
              <Link href="/admin/organizacoes" className="font-semibold text-brand hover:underline">Organizações</Link>: suspender,
              reativar e prolongar o período experimental, sempre com motivo registado.
            </span>
          </li>
          <li className="flex gap-3 rounded-xl bg-surface-low p-4">
            <Banknote className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <span>
              <Link href="/admin/levantamentos" className="font-semibold text-brand hover:underline">Levantamentos</Link>: aprovar ou
              recusar os pedidos das organizações e repetir transferências falhadas.
            </span>
          </li>
          <li className="flex gap-3 rounded-xl bg-surface-low p-4">
            <ShieldHalf className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <span>
              <Link href="/admin/auditoria" className="font-semibold text-brand hover:underline">Auditoria</Link>: ações da plataforma e
              eventos de autenticação (inícios de sessão, 2FA, falhas).
            </span>
          </li>
        </ul>
      </Card>
    </div>
  );
}
