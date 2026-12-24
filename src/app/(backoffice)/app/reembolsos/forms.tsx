"use client";

import { Loader2, RotateCcw, Undo2 } from "lucide-react";
import { startTransition, useActionState, useMemo, useState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import type { CurrencyCode } from "@/shared/domain/money";
import { fmtMoney } from "@/shared/ui/format";
import { Alert, Button, Field, Input, Textarea } from "@/shared/ui/primitives";
import { approveRefundAction, createRefundAction, rejectRefundAction, retryRefundAction } from "./actions";

export interface RefundableTicket {
  id: string;
  publicCode: string;
  batchName: string;
  /** Valor líquido em unidades mínimas (string: bigint não atravessa para o cliente). */
  netMinor: string;
  refundable: boolean;
  statusLabel: string;
}

export function StaffRefundForm({
  orderId,
  currency,
  tickets,
  wholePaymentMinor,
  idempotencyKey,
}: {
  orderId: string;
  currency: CurrencyCode;
  tickets: RefundableTicket[];
  /** Pedido em revisão sem bilhetes: valor do pagamento por devolver. */
  wholePaymentMinor: string | null;
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(createRefundAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Depois de um reembolso a página é revalidada com uma chave nova: a seleção anterior já não vale.
  const [selectionKey, setSelectionKey] = useState(idempotencyKey);
  if (selectionKey !== idempotencyKey) {
    setSelectionKey(idempotencyKey);
    setSelected(new Set());
  }
  const total = useMemo(() => {
    if (wholePaymentMinor) return BigInt(wholePaymentMinor);
    return tickets.filter((t) => t.refundable && selected.has(t.id)).reduce((a, t) => a + BigInt(t.netMinor), 0n);
  }, [selected, tickets, wholePaymentMinor]);
  const available = tickets.filter((t) => t.refundable);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <form
      className="space-y-4"
      noValidate
      key={idempotencyKey}
      // Submissão manual: com `action={...}` o React repõe o formulário depois de cada envio e as caixas
      // marcadas ficariam desmarcadas no ecrã, embora continuassem selecionadas no estado.
      onSubmit={(e) => {
        e.preventDefault();
        const n = wholePaymentMinor ? 0 : tickets.filter((t) => t.refundable && selected.has(t.id)).length;
        const what = wholePaymentMinor ? "o pagamento inteiro" : `${n} bilhete${n === 1 ? "" : "s"}`;
        if (!window.confirm(`Reembolsar ${what}? Os bilhetes deixam de dar entrada imediatamente. Esta ação não pode ser anulada.`)) {
          return;
        }
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      {wholePaymentMinor ? (
        <Alert tone="warning" title="Pagamento sem bilhetes emitidos">
          O pagamento chegou depois de a reserva expirar e já não havia lugares. O reembolso devolve o pagamento inteiro.
        </Alert>
      ) : (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Bilhetes a reembolsar</legend>
          {available.length === 0 ? (
            <p className="text-sm text-muted">Não há bilhetes reembolsáveis neste pedido.</p>
          ) : (
            <ul className="divide-y divide-divider rounded-xl border border-divider">
              {tickets.map((t) => (
                <li key={t.id}>
                  <label
                    className={`flex items-center gap-3 px-3 py-2.5 text-sm ${t.refundable ? "cursor-pointer hover:bg-surface-low" : "opacity-60"}`}
                  >
                    <input
                      type="checkbox"
                      name="ticketIds"
                      value={t.id}
                      disabled={!t.refundable}
                      checked={t.refundable && selected.has(t.id)}
                      onChange={() => toggle(t.id)}
                      aria-label={`${t.publicCode} — ${t.batchName}`}
                      className="h-4 w-4 accent-[var(--color-brand)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-mono text-xs">{t.publicCode}</span>
                      <span className="block text-xs text-muted">
                        {t.batchName}
                        {!t.refundable && ` · ${t.statusLabel}`}
                      </span>
                    </span>
                    <span className="tabular font-semibold">{fmtMoney(BigInt(t.netMinor), currency)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {err.ticketIds && <p className="mt-1.5 text-xs font-medium text-danger-ink">{err.ticketIds}</p>}
        </fieldset>
      )}

      <Field label="Motivo" name="reason" error={err.reason} hint="Fica no histórico do pedido e na auditoria. O comprador não vê este texto.">
        <Textarea id="reason" name="reason" maxLength={500} required defaultValue={v.reason} invalid={!!err.reason} />
      </Field>
      <Field
        label={`Valor a devolver (${currency})`}
        name="amount"
        error={err.amount}
        hint={`Vazio = valor pago pelos bilhetes escolhidos (${fmtMoney(total, currency)}). Pode reter uma parte, nunca devolver mais.`}
      >
        <Input id="amount" name="amount" inputMode="decimal" placeholder={fmtMoney(total, currency)} defaultValue={v.amount} invalid={!!err.amount} />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-low px-4 py-3">
        <span className="text-sm text-on-surface-variant">Total selecionado</span>
        <span className="tabular font-display text-xl font-bold">{fmtMoney(total, currency)}</span>
      </div>
      <Button type="submit" variant="danger" className="w-full" disabled={pending || total <= 0n}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Undo2 className="h-4 w-4" aria-hidden />}
        Confirmar reembolso e anular bilhetes
      </Button>
    </form>
  );
}

export function DecideRequestForms({ refundId, orderId }: { refundId: string; orderId: string }) {
  const [approveState, approve, approving] = useActionState(approveRefundAction, initialActionState);
  const [rejectState, reject, rejecting] = useActionState(rejectRefundAction, initialActionState);
  const err = rejectState.fieldErrors ?? {};
  const message = approveState.message ? approveState : rejectState.message ? rejectState : null;
  return (
    <div className="space-y-3">
      {message && <Alert tone={message.ok ? "success" : "danger"}>{message.message}</Alert>}
      <form
        action={approve}
        onSubmit={(e) => {
          if (!window.confirm("Aprovar o reembolso? Os bilhetes deixam de dar entrada imediatamente.")) e.preventDefault();
        }}
      >
        <input type="hidden" name="refundId" value={refundId} />
        <input type="hidden" name="orderId" value={orderId} />
        <Button type="submit" variant="danger" className="w-full" disabled={approving || rejecting}>
          {approving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Undo2 className="h-4 w-4" aria-hidden />}
          Aprovar reembolso e anular bilhetes
        </Button>
      </form>
      <details className="rounded-xl border border-divider bg-surface-lowest px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Recusar pedido (com justificação)</summary>
        <form action={reject} className="mt-3 space-y-3" noValidate>
          <input type="hidden" name="refundId" value={refundId} />
          <input type="hidden" name="orderId" value={orderId} />
          <Field label="Motivo da recusa" name="rejectionReason" error={err.rejectionReason} hint="O comprador vê este texto na página do pedido.">
            <Textarea
              id="rejectionReason"
              name="rejectionReason"
              maxLength={300}
              required
              defaultValue={rejectState.values?.rejectionReason}
              invalid={!!err.rejectionReason}
            />
          </Field>
          <Button type="submit" variant="secondary" disabled={approving || rejecting}>
            {rejecting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Recusar pedido
          </Button>
        </form>
      </details>
    </div>
  );
}

export function RetryRefundButton({ refundId, orderId }: { refundId: string; orderId?: string }) {
  const [state, action, pending] = useActionState(retryRefundAction, initialActionState);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="refundId" value={refundId} />
      {orderId && <input type="hidden" name="orderId" value={orderId} />}
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />}
        Tentar novamente
      </Button>
      {state.message && <p className={`text-xs ${state.ok ? "text-success-ink" : "text-danger-ink"}`}>{state.message}</p>}
    </form>
  );
}
