import { Banknote, TicketPercent, Users } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { getEventForOrg } from "@/modules/events/application/events";
import { can } from "@/modules/identity/domain/auth-context";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { listCouponsForEvent } from "@/modules/ticketing/application/coupons";
import { formatCouponValue } from "@/modules/ticketing/domain/coupons";
import { isAppError } from "@/shared/domain/errors";
import { formatInZone, utcToZonedLocal } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtInt, fmtMoney } from "@/shared/ui/format";
import { ButtonLink, Card, CardHeader, EmptyState, KpiCard, PageHeader, ProgressBar, StatusPill } from "@/shared/ui/primitives";
import { CouponActiveToggle, CreateCouponForm, EditCouponForm } from "./forms";

export const metadata = { title: "Cupões" };

type Props = { params: Promise<{ id: string }> };

export default async function CouponsPage({ params }: Props) {
  const ctx = await requireAuth("event.read");
  // Gerir: quem define preços (batch.write). Consultar: também o responsável financeiro.
  const canManage = can(ctx, "batch.write");
  if (!canManage && !can(ctx, "finance.read")) redirect("/app/sem-permissao");
  const { id } = await params;

  let event, coupons;
  try {
    event = await getEventForOrg(db, ctx, id);
    coupons = await listCouponsForEvent(db, ctx, event.id);
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const batches = await db.ticketBatch.findMany({
    where: { eventId: event.id, status: { not: "CLOSED" } },
    select: { id: true, name: true },
    orderBy: { sortOrder: "asc" },
  });

  const now = new Date();
  const usable = coupons.filter((c) => c.active && (!c.expiresAt || c.expiresAt > now) && c.timesRedeemed < c.maxRedemptions);
  const paidUses = coupons.reduce((a, c) => a + c.paidOrders, 0);
  const granted = coupons.reduce((a, c) => a + c.discountGrantedMinor, 0n);
  const open = event.status !== "CANCELLED" && event.status !== "ENDED";

  return (
    <>
      <PageHeader
        eyebrow={event.title}
        title="Cupões de desconto"
        description="Códigos promocionais com limite de utilizações, validade e lotes abrangidos."
        actions={
          <ButtonLink href={`/app/eventos/${event.id}`} variant="secondary">
            Voltar ao evento
          </ButtonLink>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <KpiCard
          label="Cupões utilizáveis"
          value={
            <>
              {fmtInt(usable.length)} <span className="text-base font-medium text-muted">/ {fmtInt(coupons.length)}</span>
            </>
          }
          hint="Ativos, dentro da validade e com utilizações disponíveis"
          icon={<TicketPercent className="h-5 w-5" />}
        />
        <KpiCard
          label="Pedidos pagos com cupão"
          value={fmtInt(paidUses)}
          hint={`${fmtInt(coupons.reduce((a, c) => a + c.pendingOrders, 0))} pendentes de pagamento`}
          icon={<Users className="h-5 w-5" />}
        />
        <KpiCard
          label="Desconto concedido"
          value={fmtMoney(granted, event.currency)}
          hint="Soma dos descontos em pedidos pagos"
          icon={<Banknote className="h-5 w-5" />}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        <Card>
          <CardHeader eyebrow="Campanhas" title="Cupões do evento" />
          {coupons.length === 0 ? (
            <EmptyState title="Ainda sem cupões" description={canManage ? "Crie o primeiro cupão no formulário ao lado." : "A equipa ainda não criou cupões para este evento."} />
          ) : (
            <ul className="space-y-3">
              {coupons.map((c) => {
                const expired = !!c.expiresAt && c.expiresAt <= now;
                const exhausted = c.timesRedeemed >= c.maxRedemptions;
                const pill = !c.active
                  ? { tone: "neutral" as const, label: "Desativado" }
                  : expired
                    ? { tone: "warning" as const, label: "Expirado" }
                    : exhausted
                      ? { tone: "warning" as const, label: "Esgotado" }
                      : { tone: "success" as const, label: "Ativo" };
                const pct = (c.timesRedeemed / c.maxRedemptions) * 100;
                return (
                  <li key={c.id} className="rounded-2xl border border-divider bg-surface-lowest p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="mb-1 flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-navy px-2 py-0.5 font-mono text-sm font-bold tracking-wide text-white">{c.code}</span>
                          <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                        </div>
                        {c.description && <p className="text-sm text-on-surface-variant">{c.description}</p>}
                        <p className="mt-1 text-xs text-muted">
                          {c.batchNames.length > 0 ? `Lotes: ${c.batchNames.join(", ")}` : "Todos os lotes"} ·{" "}
                          {c.expiresAt ? `válido até ${formatInZone(c.expiresAt, event.timezone)}` : "sem prazo"}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="tabular font-display text-xl font-bold">{formatCouponValue(c.type, c.value, event.currency)}</p>
                        <p className="tabular text-xs text-muted">Concedido: {fmtMoney(c.discountGrantedMinor, event.currency)}</p>
                      </div>
                    </div>
                    <div className="mt-3 space-y-1.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">
                          {fmtInt(c.paidOrders)} pagos · {fmtInt(c.pendingOrders)} pendentes · limite {fmtInt(c.maxRedemptions)}
                        </span>
                        <span className="tabular font-semibold">
                          {fmtInt(c.timesRedeemed)} / {fmtInt(c.maxRedemptions)}
                        </span>
                      </div>
                      <ProgressBar value={pct} tone={pct >= 90 ? "danger" : "brand"} label={`Utilizações do cupão ${c.code}`} />
                    </div>
                    {canManage && open && (
                      <div className="mt-3 flex flex-wrap items-start gap-3">
                        <CouponActiveToggle eventId={event.id} couponId={c.id} code={c.code} active={c.active} />
                        <details className="min-w-0 flex-1">
                          <summary className="cursor-pointer py-1.5 text-xs font-semibold text-brand">Alterar limite ou validade</summary>
                          <div className="mt-3">
                            <EditCouponForm
                              eventId={event.id}
                              couponId={c.id}
                              code={c.code}
                              maxRedemptions={c.maxRedemptions}
                              expiresAtLocal={c.expiresAt ? utcToZonedLocal(c.expiresAt, event.timezone) : ""}
                            />
                          </div>
                        </details>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {canManage && (
          <Card className="h-fit">
            <CardHeader eyebrow="Nova campanha" title="Criar cupão" />
            {open ? (
              <CreateCouponForm eventId={event.id} currency={event.currency} batches={batches} />
            ) : (
              <p className="text-sm text-on-surface-variant">O evento está cancelado ou terminado; já não é possível criar cupões.</p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
