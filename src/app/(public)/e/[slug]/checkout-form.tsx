"use client";

import { Loader2, Lock, Minus, Plus, ShoppingBag, TicketPercent, X } from "lucide-react";
import { useActionState, useMemo, useState, useTransition } from "react";
import { type CouponType, computeDiscount, formatCouponValue } from "@/modules/ticketing/domain/coupons";
import { initialActionState } from "@/shared/application/action-state";
import { type CurrencyCode, formatMoney, money } from "@/shared/domain/money";
import { Alert, Button, Field, Input, StatusPill } from "@/shared/ui/primitives";
import { checkoutAction, previewCouponAction } from "./actions";

interface AppliedCoupon {
  code: string;
  type: CouponType;
  value: bigint;
  batchIds: string[];
}

export interface PublicBatch {
  id: string;
  name: string;
  description: string | null;
  priceMinor: string;
  available: number;
  maxPerOrder: number;
  onSale: boolean;
}

export function CheckoutForm({
  eventSlug,
  currency,
  batches,
  idempotencyKey,
}: {
  eventSlug: string;
  currency: CurrencyCode;
  batches: PublicBatch[];
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(checkoutAction, initialActionState);
  const [qty, setQty] = useState<Record<string, number>>({});

  const [coupon, setCoupon] = useState<AppliedCoupon | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [couponError, setCouponError] = useState<string | null>(null);
  const [checkingCoupon, startCouponCheck] = useTransition();

  const lines = batches.filter((b) => (qty[b.id] ?? 0) > 0);
  const subtotal = useMemo(
    () => lines.reduce((acc, b) => acc + BigInt(b.priceMinor) * BigInt(qty[b.id] ?? 0), 0n),
    [lines, qty],
  );
  // Pré-visualização com a mesma regra do servidor; o valor final é sempre recalculado no checkout.
  const discount = useMemo(() => {
    if (!coupon) return 0n;
    const discountLines = lines.map((b) => ({ batchId: b.id, lineTotalMinor: BigInt(b.priceMinor) * BigInt(qty[b.id] ?? 0) }));
    return computeDiscount(discountLines, coupon).discountMinor;
  }, [coupon, lines, qty]);
  const total = subtotal - discount;
  const count = lines.reduce((a, b) => a + (qty[b.id] ?? 0), 0);
  const fmt = (minor: bigint) => formatMoney(money(minor, currency));

  const change = (b: PublicBatch, delta: number) =>
    setQty((q) => {
      const next = Math.max(0, Math.min((q[b.id] ?? 0) + delta, b.maxPerOrder, b.available));
      return { ...q, [b.id]: next };
    });

  const err = state.fieldErrors ?? {};
  const couponMessage = couponError ?? err.couponCode;

  const applyCoupon = () => {
    const code = couponInput.trim();
    if (!code) return;
    startCouponCheck(async () => {
      const res = await previewCouponAction(eventSlug, code);
      if (res.ok && res.coupon) {
        setCoupon({ ...res.coupon, value: BigInt(res.coupon.value) });
        setCouponError(null);
        setCouponInput("");
      } else {
        setCoupon(null);
        setCouponError(res.message ?? "Código de cupão inválido.");
      }
    });
  };

  return (
    <form action={action} className="grid gap-6 lg:grid-cols-[1fr_380px]" noValidate>
      <input type="hidden" name="eventSlug" value={eventSlug} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      <div className="space-y-4">
        {batches.map((b, i) => {
          const q = qty[b.id] ?? 0;
          const soldOut = b.available <= 0;
          return (
            <article
              key={b.id}
              className={`glass flex flex-col gap-4 p-5 sm:flex-row sm:items-center ${q > 0 ? "ring-2 ring-brand" : ""}`}
            >
              <input type="hidden" name={`qty:${b.id}`} value={q} />
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-navy px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
                    Lote {String(i + 1).padStart(2, "0")}
                  </span>
                  {!b.onSale ? (
                    <StatusPill tone="warning">Vendas pausadas</StatusPill>
                  ) : soldOut ? (
                    <StatusPill tone="neutral">Esgotado</StatusPill>
                  ) : b.available <= 20 ? (
                    <StatusPill tone="danger">Apenas {b.available} restantes</StatusPill>
                  ) : null}
                </div>
                <h3 className="text-lg font-semibold">{b.name}</h3>
                {b.description && <p className="mt-1 text-sm text-on-surface-variant">{b.description}</p>}
              </div>
              <div className="flex items-center justify-between gap-6 sm:flex-col sm:items-end">
                <div className="text-right">
                  <p className="text-xs text-muted">Por participante</p>
                  <p className="tabular font-display text-2xl font-bold">{fmt(BigInt(b.priceMinor))}</p>
                </div>
                <div className="flex items-center gap-1 rounded-xl border border-divider bg-surface-lowest p-1">
                  <button
                    type="button"
                    onClick={() => change(b, -1)}
                    disabled={q === 0}
                    className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-surface-low disabled:opacity-40"
                    aria-label={`Remover um bilhete ${b.name}`}
                  >
                    <Minus className="h-4 w-4" aria-hidden />
                  </button>
                  <output className="tabular w-8 text-center font-semibold" aria-live="polite" aria-label={`Quantidade ${b.name}`}>
                    {q}
                  </output>
                  <button
                    type="button"
                    onClick={() => change(b, 1)}
                    disabled={!b.onSale || soldOut || q >= Math.min(b.maxPerOrder, b.available)}
                    className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-surface-low disabled:opacity-40"
                    aria-label={`Adicionar um bilhete ${b.name}`}
                  >
                    <Plus className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <aside className="glass h-fit space-y-5 p-5 lg:sticky lg:top-24" aria-labelledby="resumo">
        <div className="flex items-center justify-between">
          <h3 id="resumo" className="flex items-center gap-2 text-lg font-semibold">
            <ShoppingBag className="h-5 w-5 text-brand" aria-hidden /> Resumo da reserva
          </h3>
          <span className="rounded-full bg-surface-container px-2.5 py-0.5 text-xs font-semibold">
            {count} {count === 1 ? "bilhete" : "bilhetes"}
          </span>
        </div>

        {lines.length === 0 ? (
          <p className="rounded-xl bg-surface-low px-4 py-3 text-sm text-on-surface-variant">
            Selecione a quantidade de bilhetes pretendida.
          </p>
        ) : (
          <ul className="space-y-1.5 text-sm">
            {lines.map((b) => (
              <li key={b.id} className="flex justify-between gap-2">
                <span className="text-on-surface-variant">
                  {b.name} × {qty[b.id]}
                </span>
                <span className="tabular font-medium">{fmt(BigInt(b.priceMinor) * BigInt(qty[b.id] ?? 0))}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-2 border-t border-divider pt-4">
          <input type="hidden" name="couponCode" value={coupon?.code ?? ""} />
          {coupon ? (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-success-bg px-3 py-2 text-sm text-success-ink">
              <span className="flex min-w-0 items-start gap-2">
                <TicketPercent className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  Cupão <strong className="font-mono">{coupon.code}</strong> · {formatCouponValue(coupon.type, coupon.value, currency)}
                  {coupon.batchIds.length > 0 && " em lotes selecionados"}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setCoupon(null)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-white/60"
                aria-label={`Remover o cupão ${coupon.code}`}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ) : (
            <div>
              <label htmlFor="couponInput" className="mb-1 block text-sm font-medium">
                Cupão de desconto
              </label>
              <div className="flex gap-2">
                <Input
                  id="couponInput"
                  value={couponInput}
                  onChange={(e) => {
                    setCouponInput(e.target.value.toUpperCase());
                    setCouponError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      applyCoupon();
                    }
                  }}
                  maxLength={30}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono uppercase"
                  invalid={!!couponMessage}
                  aria-describedby={couponMessage ? "couponInput-error" : undefined}
                />
                <Button type="button" variant="secondary" onClick={applyCoupon} disabled={checkingCoupon || !couponInput.trim()}>
                  {checkingCoupon ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Aplicar"}
                </Button>
              </div>
            </div>
          )}
          {couponMessage && (
            <p id="couponInput-error" role="alert" className="text-sm text-danger-ink">
              {couponMessage}
            </p>
          )}
          {coupon && lines.length > 0 && discount === 0n && (
            <p className="text-sm text-warning-ink">O cupão não se aplica aos bilhetes selecionados.</p>
          )}
        </div>

        <div className="space-y-1.5 border-t border-divider pt-4">
          {discount > 0n && (
            <>
              <div className="flex justify-between gap-2 text-sm">
                <span className="text-on-surface-variant">Subtotal</span>
                <span className="tabular">{fmt(subtotal)}</span>
              </div>
              <div className="flex justify-between gap-2 text-sm text-success-ink">
                <span>Desconto ({coupon?.code})</span>
                <span className="tabular">−{fmt(discount)}</span>
              </div>
            </>
          )}
          <div className="flex items-baseline justify-between">
            <span className="font-semibold">Total a pagar</span>
            <span className="tabular font-display text-2xl font-bold">{fmt(total)}</span>
          </div>
        </div>

        <div className="space-y-3">
          <Field label="Nome completo" name="buyerName" error={err.buyerName}>
            <Input id="buyerName" name="buyerName" autoComplete="name" required defaultValue={state.values?.buyerName} invalid={!!err.buyerName} />
          </Field>
          <Field label="Email" name="buyerEmail" error={err.buyerEmail} hint="Enviamos para aqui o link dos bilhetes.">
            <Input id="buyerEmail" name="buyerEmail" type="email" autoComplete="email" required defaultValue={state.values?.buyerEmail} invalid={!!err.buyerEmail} />
          </Field>
          <Field label="NIF para fatura (opcional)" name="buyerTaxId" error={err.buyerTaxId}>
            <Input id="buyerTaxId" name="buyerTaxId" inputMode="text" maxLength={20} defaultValue={state.values?.buyerTaxId} invalid={!!err.buyerTaxId} />
          </Field>
        </div>

        {state.message && !err.couponCode && <Alert tone="danger">{state.message}</Alert>}

        <Button type="submit" variant="primary" className="w-full py-3" disabled={pending || count === 0}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
          {pending ? "A reservar…" : "Continuar para pagamento"}
        </Button>
        <p className="text-center text-xs text-muted">
          Os bilhetes ficam reservados durante o pagamento e só são emitidos após confirmação do processador.
        </p>
      </aside>
    </form>
  );
}
