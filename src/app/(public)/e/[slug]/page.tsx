import { CalendarDays, MapPin, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import { getPublishedEventBySlug } from "@/modules/events/application/events";
import { loadEntitlement } from "@/modules/subscriptions/application/subscriptions";
import { formatDateRange } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { EmptyState } from "@/shared/ui/primitives";
import { CheckoutForm } from "./checkout-form";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const event = await getPublishedEventBySlug(db, slug);
  return { title: event?.title ?? "Evento" };
}

export default async function EventPage({ params }: Props) {
  const { slug } = await params;
  const event = await getPublishedEventBySlug(db, slug);
  if (!event) notFound();

  const now = new Date();
  const batches = event.batches
    .filter((b) => !b.salesEndAt || b.salesEndAt > now)
    .map((b) => ({
      id: b.id,
      name: b.name,
      description: b.description,
      priceMinor: b.priceMinor.toString(),
      available: Math.max(0, b.quantityTotal - b.quantitySold - b.quantityReserved),
      maxPerOrder: b.maxPerOrder,
      onSale: b.status === "ON_SALE" && (!b.salesStartAt || b.salesStartAt <= now),
    }));
  const ended = event.endsAt <= now;
  // Organização sem plano em vigor (ADR-0017): o checkout recusa; o comprador não vê o motivo interno.
  const salesOpen = (await loadEntitlement(db, event.organizationId, now)).canSell;

  return (
    <>
      <section className="relative overflow-hidden bg-navy text-white">
        <div className="pointer-events-none absolute -right-24 -top-32 h-96 w-96 rounded-full bg-brand/30 blur-3xl" aria-hidden />
        <div className="relative mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-16">
          <p className="mb-3 text-sm font-semibold text-cyan">{event.organization.name}</p>
          <h1 className="max-w-4xl text-3xl font-bold leading-tight sm:text-4xl">{event.title}</h1>
          {event.description && <p className="mt-4 max-w-3xl whitespace-pre-line text-slate-300">{event.description}</p>}
          <div className="mt-6 grid max-w-3xl gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
                <CalendarDays className="h-4 w-4 text-cyan" aria-hidden /> Datas
              </p>
              <p className="font-semibold">{formatDateRange(event.startsAt, event.endsAt, event.timezone)}</p>
              <p className="text-xs text-slate-400">Hora local ({event.timezone})</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
                <MapPin className="h-4 w-4 text-cyan" aria-hidden /> Local
              </p>
              <p className="font-semibold">{event.venueName}</p>
              <p className="text-xs text-slate-400">
                {[event.venueAddress, event.city].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="mb-1 text-xs font-bold uppercase tracking-wider text-brand">Bilhética oficial</p>
            <h2 className="text-2xl font-bold sm:text-3xl">Escolha o seu passe de acesso</h2>
          </div>
          <p className="flex items-center gap-2 rounded-xl border border-divider bg-surface-lowest px-3 py-2 text-xs text-on-surface-variant">
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden /> Checkout seguro · preços em {event.currency}
          </p>
        </div>
        {ended ? (
          <EmptyState title="Este evento já terminou" description="As vendas estão encerradas." />
        ) : !salesOpen ? (
          <EmptyState title="Vendas temporariamente fechadas" description="Os bilhetes deste evento não estão à venda neste momento. Volte mais tarde ou contacte o organizador." />
        ) : batches.length === 0 ? (
          <EmptyState title="Sem bilhetes disponíveis" description="O organizador ainda não abriu lotes para venda." />
        ) : (
          <CheckoutForm eventSlug={event.slug} currency={event.currency} batches={batches} idempotencyKey={randomUUID()} />
        )}
      </section>
    </>
  );
}
