import { randomUUID } from "node:crypto";
import { clsx } from "clsx";
import { Building2, CalendarCheck, Check, Gem, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { ENTERPRISE_NOTICE_WINDOWS } from "@/modules/notifications/application/emails";
import { type ChargeRow, getSubscriptionOverview } from "@/modules/subscriptions/application/subscriptions";
import {
  ANNUAL_MONTHS_CHARGED,
  type Interval,
  PLANS,
  PLAN_CODES,
  type PlanCode,
  type PlanLimits,
  classifyChange,
  daysUntil,
  listPriceMinor,
  PAST_DUE_GRACE_MS,
  planName,
  upgradeProrationMinor,
} from "@/modules/subscriptions/domain/plans";
import { isSubscriptionBillingSimulated } from "@/modules/subscriptions/infrastructure/registry";
import type { CurrencyCode } from "@/shared/domain/money";
import { formatInZone } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtMoney } from "@/shared/ui/format";
import { Alert, Card, CardHeader, EmptyState, KpiCard, PageHeader, ProgressBar, StatusPill } from "@/shared/ui/primitives";
import { CancelSubscriptionButton, PayOverdueButton, PlanButton, VerifyChargeButton } from "./forms";

export const metadata = { title: "Plano & Subscrição" };

type Props = { searchParams: Promise<{ ciclo?: string }> };

const INTERVAL_LABEL: Record<Interval, string> = { MONTHLY: "mensal", ANNUAL: "anual" };
const PER: Record<Interval, string> = { MONTHLY: "/ mês", ANNUAL: "/ ano" };
const KIND_LABEL: Record<ChargeRow["kind"], string> = { INITIAL: "Subscrição", UPGRADE: "Subida de plano (rateio)", RENEWAL: "Renovação" };
const CHARGE_STATUS: Record<ChargeRow["status"], { tone: "success" | "warning" | "danger"; label: string }> = {
  SUCCEEDED: { tone: "success", label: "Pago" },
  PENDING: { tone: "warning", label: "Por confirmar" },
  FAILED: { tone: "danger", label: "Recusado" },
};

/** O que todos os planos incluem (capacidades que existem hoje). */
const COMMON = [
  "Bilhetes digitais com QR assinado",
  "Check-in online e offline em várias portarias",
  "Reembolsos, carteira e levantamentos",
  "Equipa com papéis e permissões",
];

function limitLines(limits: PlanLimits): string[] {
  return [
    limits.maxActiveEvents === null ? "Eventos publicados em simultâneo sem limite" : `Até ${limits.maxActiveEvents} eventos publicados em simultâneo`,
    limits.maxGateTeam === null ? "Equipa de portaria sem limite" : `Até ${limits.maxGateTeam} pessoas na equipa de portaria`,
  ];
}

export default async function PlanPage({ searchParams }: Props) {
  const ctx = await requireAuth("finance.read");
  const { ciclo } = await searchParams;
  const o = await getSubscriptionOverview(db, ctx);
  const now = new Date();
  const simulated = isSubscriptionBillingSimulated();
  const { entitlement: ent, subscription: sub, currency, usage } = o;
  const date = (d: Date) => formatInZone(d, o.timezone, { dateStyle: "long", timeStyle: undefined });
  const shortDate = (d: Date) => formatInZone(d, o.timezone, { dateStyle: "short", timeStyle: undefined });
  const dateTime = (d: Date) => formatInZone(d, o.timezone);

  const live = sub && sub.status !== "ENDED" && ent.state !== "ENDED" ? sub : null;
  const interval: Interval = ciclo === "anual" ? "ANNUAL" : ciclo === "mensal" ? "MONTHLY" : ((live?.interval as Interval | undefined) ?? "MONTHLY");
  const enterprise = live?.plan === "ENTERPRISE" ? live : null;
  const mayChangeLive = !!live && !enterprise && ent.state === "ACTIVE" && !live.cancelAtPeriodEnd && !o.pendingCharge;

  return (
    <>
      <PageHeader
        eyebrow="Organização & ecossistema"
        title="Plano & Subscrição"
        description="O plano decide se a bilheteira pública vende e quantos eventos e pessoas de portaria pode ter. O check-in dos bilhetes vendidos, os reembolsos e os levantamentos funcionam sempre."
      />

      {simulated && (
        <div className="mb-6">
          <Alert tone="warning" title="Modo simulado">
            Os pagamentos da subscrição são simulados e nenhum dinheiro é cobrado. Não são faturas: a faturação certificada chega com a integração VN INVOICE.
          </Alert>
        </div>
      )}

      <StatusBanner o={o} date={date} dateTime={dateTime} now={now} />

      {o.pendingCharge && (
        <div className="mb-6">
          <Card>
            <CardHeader eyebrow="Pagamento" title="Pagamento por confirmar" />
            <p className="mb-4 text-sm text-muted">
              Pedido a {dateTime(o.pendingCharge.createdAt)} ({fmtMoney(o.pendingCharge.amountMinor, o.pendingCharge.currency as CurrencyCode)}). O provider ainda não
              confirmou; enquanto isso não é possível fazer outro pagamento.
            </p>
            {o.canManage && o.pendingChargeStuck && <VerifyChargeButton />}
          </Card>
        </div>
      )}

      <div className="mb-8 grid gap-4 sm:grid-cols-2">
        <KpiCard
          label="Eventos publicados em curso"
          value={ent.limits.maxActiveEvents === null ? String(usage.activeEvents) : `${usage.activeEvents} de ${ent.limits.maxActiveEvents}`}
          hint={ent.limits.maxActiveEvents === null ? "Sem limite no plano atual" : "Eventos publicados que ainda não terminaram"}
          icon={<CalendarCheck className="h-5 w-5" />}
        />
        <KpiCard
          label="Equipa de portaria"
          value={ent.limits.maxGateTeam === null ? String(usage.gateTeam) : `${usage.gateTeam} de ${ent.limits.maxGateTeam}`}
          hint="Chefes e operadores de portaria, incluindo convites pendentes"
          icon={<Users className="h-5 w-5" />}
        />
      </div>

      <section aria-labelledby="planos" className="mb-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-brand">Planos</p>
            <h2 id="planos" className="font-display text-xl font-semibold">
              Escolha o plano da organização
            </h2>
          </div>
          <nav aria-label="Ciclo de faturação" className="inline-flex rounded-full border border-divider bg-surface-container p-1 text-sm font-semibold">
            {(["MONTHLY", "ANNUAL"] as const).map((i) => (
              <Link
                key={i}
                href={`/app/plano?ciclo=${i === "ANNUAL" ? "anual" : "mensal"}`}
                aria-current={interval === i ? "page" : undefined}
                className={clsx("rounded-full px-4 py-1.5", interval === i ? "bg-white text-on-surface shadow-sm" : "text-muted hover:text-on-surface")}
                scroll={false}
              >
                {i === "MONTHLY" ? "Mensal" : "Anual · 2 meses grátis"}
              </Link>
            ))}
          </nav>
        </div>

        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
          {PLAN_CODES.map((code) => (
            <PlanCard
              key={code}
              code={code}
              interval={interval}
              currency={currency}
              o={o}
              live={live}
              mayChangeLive={mayChangeLive}
              now={now}
              date={date}
            />
          ))}
          <Card className={clsx("flex flex-col", enterprise && "ring-2 ring-brand")}>
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Festivais & congressos</p>
                <h3 className="font-display text-xl font-semibold">Enterprise</h3>
              </div>
              <Building2 className="h-5 w-5 text-muted" aria-hidden />
            </div>
            <p className="mb-4 text-sm text-muted">Contrato à medida para operações de grande escala, com condições negociadas.</p>
            <p className="mb-4 font-display text-2xl font-semibold">{enterprise ? "Por contrato" : "Sob proposta"}</p>
            <ul className="mb-6 space-y-2 text-sm">
              {(enterprise ? [...limitLines(ent.limits), ...COMMON] : ["Limites à medida do contrato", "Condições e preço por contrato", ...COMMON]).map((f) => (
                <li key={f} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  {f}
                </li>
              ))}
            </ul>
            {enterprise ? (
              <p className="mt-auto rounded-xl bg-success-bg px-4 py-3 text-center text-sm font-semibold text-success-ink">Plano atual</p>
            ) : (
              <p className="mt-auto rounded-xl bg-surface-container px-4 py-3 text-sm text-muted">
                Fale com a equipa VN TICKETS. O contrato é atribuído pela plataforma, não se subscreve aqui.
              </p>
            )}
          </Card>
        </div>
      </section>

      {live && !enterprise && o.canManage && (
        <div className="mb-8">
          <Card>
            <CardHeader eyebrow="Subscrição" title={live.cancelAtPeriodEnd ? "Retomar a subscrição" : "Cancelar a subscrição"} />
            <p className="mb-4 text-sm text-muted">
              {live.cancelAtPeriodEnd
                ? `A subscrição termina a ${date(live.currentPeriodEnd)}. Retome-a para continuar a renovar automaticamente.`
                : `Sem fidelização: ao cancelar, tudo continua a funcionar até ${date(live.currentPeriodEnd)} e não há mais cobranças.`}
            </p>
            {ent.state !== "PAST_DUE" && <CancelSubscriptionButton cancel={!live.cancelAtPeriodEnd} periodEndLabel={date(live.currentPeriodEnd)} />}
          </Card>
        </div>
      )}

      <Card>
        <CardHeader eyebrow="Histórico" title="Pagamentos da subscrição" />
        {o.charges.length === 0 ? (
          <EmptyState title="Ainda sem pagamentos" description="Os pagamentos da subscrição e das renovações aparecem aqui." />
        ) : (
          <div className="-mx-5 overflow-x-auto sm:-mx-6">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-divider text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-5 py-2 font-semibold sm:px-6">Data</th>
                  <th className="px-5 py-2 font-semibold">Descrição</th>
                  <th className="px-5 py-2 font-semibold">Período</th>
                  <th className="px-5 py-2 font-semibold">Estado</th>
                  <th className="px-5 py-2 text-right font-semibold sm:px-6">Valor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {o.charges.map((c) => {
                  const st = CHARGE_STATUS[c.status];
                  return (
                    <tr key={c.id}>
                      <td className="px-5 py-3 sm:px-6">
                        {dateTime(c.createdAt)}
                        <span className="block text-xs text-muted">{c.requestedBy ? `por ${c.requestedBy.name}` : "automática"}</span>
                      </td>
                      <td className="px-5 py-3">
                        <span className="font-medium">
                          {KIND_LABEL[c.kind]} · {planName(c.plan)} {INTERVAL_LABEL[c.interval as Interval]}
                        </span>
                        {c.providerReference && <span className="block break-all font-mono text-xs text-muted">{c.providerReference}</span>}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 tabular">
                        {shortDate(c.periodStart)} – {shortDate(c.periodEnd)}
                      </td>
                      <td className="px-5 py-3">
                        <StatusPill tone={st.tone}>{st.label}</StatusPill>
                        {c.status === "FAILED" && c.failureReason && <span className="mt-1 block text-xs text-danger-ink">{c.failureReason}</span>}
                      </td>
                      <td className="tabular whitespace-nowrap px-5 py-3 text-right font-semibold sm:px-6">
                        {fmtMoney(c.amountMinor, c.currency as CurrencyCode)}
                        {c.isSimulated && <span className="block text-xs font-normal text-muted">simulado</span>}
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

type Overview = Awaited<ReturnType<typeof getSubscriptionOverview>>;

function StatusBanner({ o, date, dateTime, now }: { o: Overview; date: (d: Date) => string; dateTime: (d: Date) => string; now: Date }) {
  const { entitlement: ent, subscription: sub } = o;
  const closed = "A bilheteira pública está fechada e não é possível publicar eventos. O check-in dos bilhetes já vendidos, os reembolsos e os levantamentos continuam.";

  if (ent.state === "TRIAL" && ent.trialEndsAt) {
    const total = ent.trialEndsAt.getTime() - o.trialStartedAt.getTime();
    const elapsed = Math.max(0, now.getTime() - o.trialStartedAt.getTime());
    const left = daysUntil(ent.trialEndsAt, now);
    return (
      <div className="mb-6">
        <section className="rounded-2xl bg-gradient-to-br from-navy to-brand-dark p-5 text-white shadow-sm sm:p-6">
          <StatusPill tone="brand">Período experimental</StatusPill>
          <h2 className="mt-3 font-display text-2xl font-semibold">
            {left === 1 ? "Resta 1 dia" : `Restam ${left} dias`} de período experimental
          </h2>
          <p className="mt-1 text-sm text-white/80">Termina a {date(ent.trialEndsAt)}. Até lá tem o produto completo, sem limites.</p>
          <div className="mt-4 max-w-lg">
            <ProgressBar value={total > 0 ? (elapsed / total) * 100 : 100} label="Período experimental decorrido" />
          </div>
          <p className="mt-4 max-w-2xl text-sm text-white/80">
            Se não escolher um plano até lá, a bilheteira pública fecha e deixa de ser possível publicar eventos; o check-in dos bilhetes já vendidos, os reembolsos e os
            levantamentos continuam. Subscrever agora não encurta o experimental: o período pago começa quando ele terminar.
          </p>
        </section>
      </div>
    );
  }

  if ((ent.state === "ACTIVE" || ent.state === "PAST_DUE") && sub && ent.plan === "ENTERPRISE") {
    // O fim é guardado como 00:00 do dia seguinte: mostra-se o último dia do contrato.
    const lastDay = date(new Date(sub.currentPeriodEnd.getTime() - 60_000));
    const graceLastDay = date(new Date(sub.currentPeriodEnd.getTime() + PAST_DUE_GRACE_MS - 60_000));
    // Os mesmos 30 dias dos avisos por email (ADR-0021).
    const endingSoon = ent.state === "ACTIVE" && sub.currentPeriodEnd.getTime() - now.getTime() <= ENTERPRISE_NOTICE_WINDOWS[0].withinMs;
    return (
      <div className="mb-6 space-y-4">
        {ent.state === "PAST_DUE" && (
          <Alert tone="warning" title="Contrato por renovar">
            O contrato Enterprise terminou a {lastDay}. A bilheteira continua aberta até {graceLastDay}, inclusive; fale com a equipa VN TICKETS
            para o renovar. Depois disso, pode escolher um plano aqui.
          </Alert>
        )}
        {endingSoon && (
          <Alert tone="brand" title={`Contrato válido até ${lastDay}, inclusive`}>
            O contrato Enterprise não se renova sozinho. Fale com a equipa VN TICKETS para o renovar a tempo; sem renovação, a bilheteira fica
            aberta até {graceLastDay}, inclusive.
          </Alert>
        )}
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <StatusPill tone={ent.state === "ACTIVE" ? "success" : "warning"}>{ent.state === "ACTIVE" ? "Contrato em vigor" : "Contrato expirado"}</StatusPill>
              <h2 className="mt-3 flex items-center gap-2 font-display text-2xl font-semibold">
                <Building2 className="h-5 w-5 text-brand" aria-hidden />
                Enterprise <span className="text-base font-normal text-muted">· por contrato</span>
              </h2>
              <p className="mt-1 text-sm text-muted">Condições acordadas com a equipa VN TICKETS. Não há pagamentos nem renovação automática nesta página.</p>
            </div>
            <div className="text-sm sm:text-right">
              <p>
                <span className="font-semibold">Válido até {lastDay}</span>
                <span className="block break-all text-muted">Contrato {sub.contractReference}</span>
              </p>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if ((ent.state === "ACTIVE" || ent.state === "PAST_DUE") && sub && ent.plan) {
    const plan = { name: planName(ent.plan) };
    const startsLater = sub.currentPeriodStart > now;
    return (
      <div className="mb-6 space-y-4">
        {ent.state === "PAST_DUE" && (
          <Card>
            <Alert tone="danger" title="Renovação por pagar">
              Não foi possível cobrar a renovação de {date(sub.currentPeriodEnd)}. O plano mantém-se até{" "}
              {ent.graceEndsAt ? date(ent.graceEndsAt) : "ao fim da tolerância"}; depois a bilheteira pública fecha. Tentamos de novo todos os dias.
            </Alert>
            {o.canManage && o.nextRenewal && !o.pendingCharge && (
              <div className="mt-4">
                <PayOverdueButton amountLabel={fmtMoney(o.nextRenewal.amountMinor, o.currency)} />
              </div>
            )}
          </Card>
        )}
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <StatusPill tone={ent.state === "ACTIVE" ? "success" : "danger"}>{ent.state === "ACTIVE" ? "Plano ativo" : "Pagamento em atraso"}</StatusPill>
              <h2 className="mt-3 flex items-center gap-2 font-display text-2xl font-semibold">
                <Gem className="h-5 w-5 text-brand" aria-hidden />
                {plan.name} <span className="text-base font-normal text-muted">· {INTERVAL_LABEL[sub.interval as Interval]}</span>
              </h2>
              <p className="mt-1 text-sm text-muted">
                {fmtMoney(sub.priceMinor, o.currency)} {PER[sub.interval as Interval]}
                {startsLater ? ` · começa a ${date(sub.currentPeriodStart)}, no fim do experimental` : ""}
              </p>
            </div>
            <div className="text-sm sm:text-right">
              {sub.cancelAtPeriodEnd ? (
                <p>
                  <span className="font-semibold">Termina a {date(sub.currentPeriodEnd)}</span>
                  <span className="block text-muted">Cancelada: não volta a ser cobrada.</span>
                </p>
              ) : o.nextRenewal ? (
                <p>
                  <span className="font-semibold">Renova a {date(o.nextRenewal.at)}</span>
                  <span className="block text-muted">
                    {fmtMoney(o.nextRenewal.amountMinor, o.currency)} · {planName(o.nextRenewal.plan)} {INTERVAL_LABEL[o.nextRenewal.interval]}
                  </span>
                </p>
              ) : null}
            </div>
          </div>
          {(sub.scheduledPlan || sub.scheduledInterval) && !sub.cancelAtPeriodEnd && (
            <p className="mt-4 rounded-xl bg-surface-container px-4 py-3 text-sm">
              Mudança marcada para {date(sub.currentPeriodEnd)}: passa a{" "}
              <strong>
                {planName(sub.scheduledPlan ?? sub.plan)} {INTERVAL_LABEL[(sub.scheduledInterval ?? sub.interval) as Interval]}
              </strong>
              . Para a anular, escolha de novo o plano atual.
            </p>
          )}
        </Card>
      </div>
    );
  }

  const title =
    ent.state === "SUSPENDED"
      ? "Organização suspensa"
      : ent.state === "TRIAL_ENDED"
        ? "O período experimental terminou"
        : sub?.plan === "ENTERPRISE"
          ? "O contrato Enterprise terminou"
          : "A subscrição terminou";
  const detail =
    ent.state === "SUSPENDED"
      ? "A plataforma suspendeu a organização. Contacte a equipa VN TICKETS."
      : `${closed} Escolha um plano para voltar a vender.${sub?.endedAt ? ` Terminou a ${dateTime(sub.endedAt)}.` : ""}`;
  return (
    <div className="mb-6">
      <Alert tone="danger" title={title}>
        {detail}
      </Alert>
    </div>
  );
}

function PlanCard({
  code,
  interval,
  currency,
  o,
  live,
  mayChangeLive,
  now,
  date,
}: {
  code: PlanCode;
  interval: Interval;
  currency: CurrencyCode;
  o: Overview;
  live: Overview["subscription"];
  mayChangeLive: boolean;
  now: Date;
  date: (d: Date) => string;
}) {
  const plan = PLANS[code];
  const price = listPriceMinor(code, interval, currency);
  const featured = code === "BUSINESS";
  const isCurrent = live?.plan === code && live.interval === interval;
  const scheduledHere =
    !!live && (live.scheduledPlan ?? live.plan) === code && (live.scheduledInterval ?? live.interval) === interval && !isCurrent;

  let action: React.ReactNode = null;
  if (!o.canManage) {
    action = isCurrent ? <StatusPill tone="success">Plano atual</StatusPill> : null;
  } else if (!live) {
    const suspended = o.entitlement.state === "SUSPENDED";
    action = suspended ? null : (
      <PlanButton
        mode="subscribe"
        plan={code}
        interval={interval}
        idempotencyKey={randomUUID()}
        variant={featured ? "primary" : "secondary"}
        label={`Subscrever ${plan.name}`}
        confirmMessage={`Subscrever o ${plan.name} (${INTERVAL_LABEL[interval]}) por ${fmtMoney(price, currency)}? ${
          o.entitlement.state === "TRIAL" ? "O período pago começa no fim do experimental." : "O plano fica ativo já."
        }`}
      />
    );
  } else if (isCurrent) {
    action =
      live.scheduledPlan || live.scheduledInterval ? (
        mayChangeLive ? (
          <PlanButton
            mode="change"
            plan={code}
            interval={interval}
            idempotencyKey={randomUUID()}
            label="Manter este plano"
            confirmMessage="Anular a mudança marcada e manter o plano atual?"
          />
        ) : null
      ) : (
        <p className="rounded-xl bg-success-bg px-4 py-3 text-center text-sm font-semibold text-success-ink">Plano atual</p>
      );
  } else if (live.plan === "ENTERPRISE") {
    action = <p className="rounded-xl bg-surface-container px-4 py-3 text-center text-sm text-muted">Gerido pelo contrato Enterprise.</p>;
  } else if (scheduledHere) {
    action = <p className="rounded-xl bg-surface-container px-4 py-3 text-center text-sm font-semibold">Marcado para {date(live.currentPeriodEnd)}</p>;
  } else if (!mayChangeLive) {
    action = (
      <p className="rounded-xl bg-surface-container px-4 py-3 text-center text-sm text-muted">
        {live.cancelAtPeriodEnd ? "Retome a subscrição para mudar de plano." : "Regularize o pagamento para mudar de plano."}
      </p>
    );
  } else {
    const change = classifyChange({ plan: live.plan as PlanCode, interval: live.interval as Interval }, { plan: code, interval });
    if (change === "upgrade") {
      const due = upgradeProrationMinor(
        live.priceMinor,
        listPriceMinor(code, live.interval as Interval, currency),
        live.currentPeriodStart,
        live.currentPeriodEnd,
        now,
      );
      const intervalNote = interval !== live.interval ? ` O ciclo ${INTERVAL_LABEL[interval]} começa na renovação.` : "";
      action = (
        <PlanButton
          mode="change"
          plan={code}
          interval={interval}
          idempotencyKey={randomUUID()}
          variant="primary"
          label={`Mudar já para ${plan.name}`}
          confirmMessage={`Mudar já para o ${plan.name}? Paga agora ${fmtMoney(due, currency)}, a diferença até ${date(live.currentPeriodEnd)}.${intervalNote}`}
        />
      );
    } else {
      action = (
        <PlanButton
          mode="change"
          plan={code}
          interval={interval}
          idempotencyKey={randomUUID()}
          label={`Mudar a ${date(live.currentPeriodEnd)}`}
          confirmMessage={`Passar ao ${plan.name} (${INTERVAL_LABEL[interval]}) na renovação de ${date(live.currentPeriodEnd)}? Até lá mantém o plano atual.`}
        />
      );
    }
  }

  return (
    <Card className={clsx("flex flex-col", featured && "ring-2 ring-brand")}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className={clsx("text-xs font-semibold uppercase tracking-wide", featured ? "text-brand" : "text-muted")}>{plan.audience}</p>
          <h3 className="font-display text-xl font-semibold">{plan.name}</h3>
        </div>
        {featured ? <StatusPill tone="brand">Mais completo</StatusPill> : <ShieldCheck className="h-5 w-5 text-muted" aria-hidden />}
      </div>
      <p className="mb-4 text-sm text-muted">{plan.description}</p>
      <p className="font-display text-2xl font-semibold tabular">
        {fmtMoney(price, currency)} <span className="whitespace-nowrap text-sm font-normal text-muted">{PER[interval]}</span>
      </p>
      <p className="mb-4 mt-1 text-xs text-muted">
        {interval === "ANNUAL"
          ? `Equivale a ${fmtMoney(price / 12n, currency)} por mês (paga ${ANNUAL_MONTHS_CHARGED} meses).`
          : "Renova todos os meses. Sem fidelização."}
      </p>
      <ul className="mb-6 space-y-2 text-sm">
        {[...limitLines(plan.limits), ...COMMON].map((f) => (
          <li key={f} className="flex gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            {f}
          </li>
        ))}
      </ul>
      <div className="mt-auto">{action}</div>
    </Card>
  );
}
