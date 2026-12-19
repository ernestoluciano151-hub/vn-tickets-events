import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getOrganizationSummary } from "@/modules/platform/application/admin";
import { contractFormValues, organizationTimezone } from "@/modules/platform/application/enterprise";
import { entitlementsFor } from "@/modules/subscriptions/application/subscriptions";
import { planName } from "@/modules/subscriptions/domain/plans";
import { fmtMoney } from "@/shared/ui/format";
import type { CurrencyCode } from "@/shared/domain/money";
import { formatInZone, utcToZonedLocal } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { Card, CardHeader, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { EndEnterpriseForm, EnterpriseContractForm, ExtendTrialForm, ReactivateOrgForm, SuspendOrgForm } from "../../../forms";
import { requirePlatform } from "../../../platform-session";
import { AUDIT_LABELS, OrgStatusPill, PlanPill } from "../../status";

export const metadata = { title: "Organização · Plataforma" };

const date = new Intl.DateTimeFormat("pt-PT", { dateStyle: "medium" });
const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" });

export default async function OrganizationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePlatform(`/admin/organizacoes/${encodeURIComponent(id)}`);
  const summary = await getOrganizationSummary(db, id);
  if (!summary) notFound();
  const { org, organizers, history } = summary;
  const ent = (await entitlementsFor(db, [org.id])).get(org.id);
  const sub = org.subscription;
  const tz = organizationTimezone(org.country);
  const localDate = (d: Date) => formatInZone(d, tz, { dateStyle: "medium", timeStyle: undefined });
  // Fim do contrato guardado como 00:00 do dia seguinte: mostra-se o último dia válido.
  const lastDay = (end: Date) => localDate(new Date(end.getTime() - 60_000));
  const liveSub = sub && sub.status !== "ENDED" && ent && ent.state !== "ENDED" && ent.state !== "TRIAL_ENDED" ? sub : null;
  const enterprise = liveSub?.plan === "ENTERPRISE" ? liveSub : null;
  const today = utcToZonedLocal(new Date(), tz).slice(0, 10);
  const inAppToReplace = liveSub && liveSub.plan !== "ENTERPRISE" ? liveSub : null;

  return (
    <div className="space-y-6">
      <Link href="/admin/organizacoes" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Organizações
      </Link>
      <PageHeader eyebrow="Organização" title={org.name} description={org.slug} actions={<OrgStatusPill status={org.status} />} />

      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <Card>
          <CardHeader eyebrow="Resumo" title="Dados da organização" />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <dt className="text-on-surface-variant">País / moeda</dt>
            <dd className="font-semibold">{org.country} · {org.baseCurrency}</dd>
            <dt className="text-on-surface-variant">Criada</dt>
            <dd className="font-semibold">{date.format(org.createdAt)}</dd>
            <dt className="text-on-surface-variant">Fim do período experimental</dt>
            <dd className="font-semibold">{org.trialEndsAt ? date.format(org.trialEndsAt) : "—"}</dd>
            <dt className="text-on-surface-variant">Plano</dt>
            <dd><PlanPill ent={ent} /></dd>
            {enterprise ? (
              <>
                <dt className="text-on-surface-variant">Contrato</dt>
                <dd className="font-semibold">
                  <span className="break-all">{enterprise.contractReference}</span>
                  <span className="block text-xs font-normal text-muted">
                    Válido até {lastDay(enterprise.currentPeriodEnd)} · {fmtMoney(enterprise.priceMinor, enterprise.currency as CurrencyCode)}{" "}
                    {enterprise.interval === "ANNUAL" ? "por ano" : "por mês"}, fora da aplicação
                  </span>
                </dd>
                <dt className="text-on-surface-variant">Limites do contrato</dt>
                <dd className="font-semibold">
                  {enterprise.maxActiveEvents === null ? "Eventos sem limite" : `${enterprise.maxActiveEvents} eventos em simultâneo`}
                  <span className="block text-xs font-normal text-muted">
                    {enterprise.maxGateTeam === null ? "Equipa de portaria sem limite" : `${enterprise.maxGateTeam} pessoas na portaria`}
                  </span>
                </dd>
              </>
            ) : (
              sub &&
              sub.status !== "ENDED" && (
                <>
                  <dt className="text-on-surface-variant">Subscrição</dt>
                  <dd className="font-semibold">
                    {planName(sub.plan)} {sub.interval === "ANNUAL" ? "anual" : "mensal"} · {fmtMoney(sub.priceMinor, sub.currency as CurrencyCode)}
                    <span className="block text-xs font-normal text-muted">
                      {sub.cancelAtPeriodEnd ? "Termina" : "Renova"} a {date.format(sub.currentPeriodEnd)}
                      {sub.isSimulated ? " · simulada" : ""}
                    </span>
                  </dd>
                </>
              )
            )}
            <dt className="text-on-surface-variant">Membros · eventos · pedidos</dt>
            <dd className="font-semibold tabular">{org._count.memberships} · {org._count.events} · {org._count.orders}</dd>
          </dl>
          <h3 className="label-caps mb-2 mt-6">Organizadores (contacto de suporte)</h3>
          <ul className="divide-y divide-divider text-sm">
            {organizers.map((m) => (
              <li key={m.user.email} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <span className="font-semibold">{m.user.name}</span>
                  <span className="block text-xs text-muted">{m.user.email}</span>
                </span>
                <span className="flex gap-1.5">
                  {m.user.mfa?.enabledAt ? <StatusPill tone="success" dot={false}>2FA</StatusPill> : <StatusPill tone="neutral" dot={false}>Sem 2FA</StatusPill>}
                  {m.suspendedAt && <StatusPill tone="danger">Suspenso</StatusPill>}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHeader eyebrow="Ações" title={org.status === "SUSPENDED" ? "Reativar" : "Gerir acesso"} />
          {org.status === "SUSPENDED" ? (
            <ReactivateOrgForm organizationId={org.id} />
          ) : (
            <div className="space-y-6">
              {org.status === "TRIAL" && (
                <div className="border-b border-divider pb-6">
                  <ExtendTrialForm organizationId={org.id} />
                </div>
              )}
              <SuspendOrgForm organizationId={org.id} />
            </div>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Plano Enterprise" title={enterprise ? "Contrato Enterprise" : "Atribuir Enterprise"} />
        {org.status === "SUSPENDED" ? (
          <p className="text-sm text-on-surface-variant">Reative a organização antes de atribuir ou alterar o Enterprise.</p>
        ) : enterprise ? (
          <div className="grid gap-8 lg:grid-cols-[3fr_2fr]">
            <div>
              {ent?.state === "PAST_DUE" && (
                <p className="mb-4 rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning-ink">
                  O contrato expirou a {lastDay(enterprise.currentPeriodEnd)}. A organização continua a vender até{" "}
                  {ent.graceEndsAt ? localDate(ent.graceEndsAt) : "ao fim da tolerância"}; para o renovar, escolha uma data nova.
                </p>
              )}
              <EnterpriseContractForm
                organizationId={org.id}
                mode="update"
                currency={org.baseCurrency}
                minDate={today}
                defaults={contractFormValues(enterprise, org.country)}
              />
            </div>
            <div className="border-t border-divider pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
              <h3 className="mb-3 font-semibold">Terminar o contrato</h3>
              <EndEnterpriseForm organizationId={org.id} />
            </div>
          </div>
        ) : (
          <div className="max-w-3xl">
            <p className="mb-4 text-sm text-on-surface-variant">
              O contrato é negociado e assinado fora da aplicação. Aqui ficam a validade, os limites e a referência. O valor nunca é cobrado na aplicação e não
              há renovação automática: no fim, a organização tem 7 dias de tolerância para o contrato ser renovado.
            </p>
            <EnterpriseContractForm
              organizationId={org.id}
              mode="assign"
              currency={org.baseCurrency}
              minDate={today}
              defaults={{ contractReference: "", validUntil: "", interval: "ANNUAL", price: "", maxActiveEvents: "", maxGateTeam: "" }}
              replaceNotice={
                inAppToReplace
                  ? `A subscrição ${planName(inAppToReplace.plan)} em curso (paga até ${date.format(inAppToReplace.currentPeriodEnd)}) é substituída já. O valor do período por usar não é devolvido automaticamente: acerte-o no contrato.`
                  : undefined
              }
            />
          </div>
        )}
      </Card>

      <Card>
        <CardHeader eyebrow="Auditoria" title="Histórico da plataforma" />
        {history.length === 0 ? (
          <p className="text-sm text-on-surface-variant">Sem ações da plataforma sobre esta organização.</p>
        ) : (
          <ul className="divide-y divide-divider text-sm">
            {history.map((h) => {
              const meta = (h.metadata ?? {}) as { reason?: string };
              return (
                <li key={h.id} className="py-3">
                  <p className="font-semibold">{AUDIT_LABELS[h.action] ?? h.action}</p>
                  <p className="text-xs text-muted">{dateTime.format(h.createdAt)} · {h.actorEmail ?? "sistema"}</p>
                  {meta.reason && <p className="mt-1 text-on-surface-variant">“{meta.reason}”</p>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
