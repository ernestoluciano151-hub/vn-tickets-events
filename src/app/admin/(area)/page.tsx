import { Banknote, Building2, CalendarCheck, KeyRound, ShieldHalf, ShoppingBag, Users } from "lucide-react";
import Link from "next/link";
import { countPayoutsAwaitingPlatform } from "@/modules/payments/application/payouts";
import { platformOverview } from "@/modules/platform/application/admin";
import { listEnterpriseContractsEnding } from "@/modules/platform/application/enterprise";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { Card, CardHeader, KpiCard, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { requirePlatform } from "../platform-session";

export const metadata = { title: "Plataforma" };

const n = new Intl.NumberFormat("pt-PT");

export default async function PlatformOverviewPage() {
  await requirePlatform("/admin");
  const now = new Date();
  const [o, payoutsWaiting, ending] = await Promise.all([platformOverview(db), countPayoutsAwaitingPlatform(db), listEnterpriseContractsEnding(db, now)]);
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
      {ending.length > 0 && (
        <Card>
          <CardHeader eyebrow="Enterprise" title="Contratos a terminar" />
          <p className="-mt-2 mb-3 text-sm text-muted">
            Acabam nos próximos 30 dias ou já estão na tolerância de 7 dias. Não há renovação automática: renove-os na página da organização.
          </p>
          <ul className="divide-y divide-divider text-sm">
            {ending.map((c) => {
              // O fim é guardado como 00:00 do dia seguinte: mostra-se o último dia.
              const lastDay = (d: Date) => formatInZone(new Date(d.getTime() - 60_000), c.timezone, { dateStyle: "medium", timeStyle: undefined });
              const daysLeft = Math.max(1, Math.ceil((c.periodEnd.getTime() - now.getTime()) / 86400_000));
              return (
                <li key={c.organizationId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span className="min-w-0">
                    <Link href={`/admin/organizacoes/${c.organizationId}`} className="font-semibold text-brand hover:underline">
                      {c.name}
                    </Link>
                    <span className="block break-all text-muted">
                      Contrato {c.contractReference}
                      {c.suspended ? " · organização suspensa" : ""}
                    </span>
                  </span>
                  {c.expired ? (
                    <StatusPill tone="warning">Expirado · vendas até {lastDay(c.graceEndsAt)}</StatusPill>
                  ) : (
                    <StatusPill tone="brand">
                      Válido até {lastDay(c.periodEnd)} · {daysLeft === 1 ? "último dia" : `${daysLeft} dias`}
                    </StatusPill>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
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
