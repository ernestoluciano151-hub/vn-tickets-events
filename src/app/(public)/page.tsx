import { CalendarDays, MapPin, ShieldCheck, Ticket, Zap } from "lucide-react";
import Link from "next/link";
import { listPublishedEvents } from "@/modules/events/application/events";
import { formatDateRange } from "@/shared/domain/time";
import { db } from "@/shared/infrastructure/db";
import { fmtMoney } from "@/shared/ui/format";
import { EmptyState, StatusPill } from "@/shared/ui/primitives";

export default async function HomePage() {
  const events = await listPublishedEvents(db);

  return (
    <>
      <section className="relative overflow-hidden bg-navy text-white">
        <div className="pointer-events-none absolute -right-32 -top-40 h-[28rem] w-[28rem] rounded-full bg-brand/30 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-40 left-10 h-80 w-80 rounded-full bg-cyan/20 blur-3xl" aria-hidden />
        <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-slate-200">
            <ShieldCheck className="h-4 w-4 text-cyan" aria-hidden /> Bilhética oficial · Angola &amp; Portugal
          </p>
          <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">
            Bilhetes digitais com QR assinado e entrada validada em tempo real.
          </h1>
          <p className="mt-4 max-w-2xl text-base text-slate-300">
            Compre o seu passe em minutos. Cada bilhete é único, verificável e protegido contra reutilização em qualquer
            portaria.
          </p>
          <div className="mt-8 grid max-w-3xl gap-3 sm:grid-cols-3">
            {[
              { icon: Ticket, title: "Bilhete digital", text: "QR Code com assinatura criptográfica" },
              { icon: Zap, title: "Check-in rápido", text: "Validação única em múltiplas portarias" },
              { icon: ShieldCheck, title: "Pagamento seguro", text: "Confirmação apenas pelo processador" },
            ].map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur">
                <Icon className="mb-2 h-5 w-5 text-cyan" aria-hidden />
                <p className="text-sm font-semibold">{title}</p>
                <p className="text-xs text-slate-300">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="eventos" className="mx-auto max-w-7xl scroll-mt-20 px-4 py-12 sm:px-6">
        <p className="mb-1 text-xs font-bold uppercase tracking-wider text-brand">Agenda</p>
        <h2 className="mb-6 text-2xl font-bold sm:text-3xl">Próximos eventos</h2>
        {events.length === 0 ? (
          <EmptyState
            icon={<CalendarDays className="h-8 w-8" />}
            title="Ainda não há eventos publicados"
            description="Volte em breve — os organizadores publicam novos eventos regularmente."
          />
        ) : (
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((e) => {
              const prices = e.batches.map((b) => b.priceMinor);
              const from = prices.length ? prices.reduce((a, b) => (b < a ? b : a)) : null;
              const remaining = e.batches.reduce((a, b) => a + b.quantityTotal - b.quantitySold - b.quantityReserved, 0);
              return (
                <li key={e.id}>
                  <Link
                    href={`/e/${e.slug}`}
                    className="glass group flex h-full flex-col gap-4 p-5 transition-shadow hover:shadow-[var(--shadow-lift)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-semibold text-muted">{e.organization.name}</p>
                      {remaining <= 0 ? (
                        <StatusPill tone="neutral">Esgotado</StatusPill>
                      ) : remaining < 50 ? (
                        <StatusPill tone="warning">Últimos {remaining}</StatusPill>
                      ) : (
                        <StatusPill tone="success">Disponível</StatusPill>
                      )}
                    </div>
                    <h3 className="text-lg font-semibold leading-snug group-hover:text-brand">{e.title}</h3>
                    <div className="space-y-1.5 text-sm text-on-surface-variant">
                      <p className="flex items-center gap-2">
                        <CalendarDays className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                        {formatDateRange(e.startsAt, e.endsAt, e.timezone)}
                      </p>
                      <p className="flex items-center gap-2">
                        <MapPin className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                        {e.venueName}, {e.city}
                      </p>
                    </div>
                    <div className="mt-auto flex items-end justify-between border-t border-divider pt-4">
                      <div>
                        <p className="text-xs text-muted">A partir de</p>
                        <p className="tabular font-display text-xl font-bold">{from !== null ? fmtMoney(from, e.currency) : "—"}</p>
                      </div>
                      <span className="rounded-xl bg-brand px-3.5 py-2 text-sm font-semibold text-white">Ver bilhetes</span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
