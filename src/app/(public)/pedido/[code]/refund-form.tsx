"use client";

import { Loader2, Undo2 } from "lucide-react";
import { startTransition, useActionState, useMemo, useState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import type { CurrencyCode } from "@/shared/domain/money";
import { fmtMoney } from "@/shared/ui/format";
import { Alert, Button, Field, Textarea } from "@/shared/ui/primitives";
import { requestRefundAction } from "./actions";

export function BuyerRefundForm({
  code,
  accessToken,
  currency,
  tickets,
  idempotencyKey,
}: {
  code: string;
  /** Token do link privado, quando a página foi aberta por ele (sem cookie). */
  accessToken: string | null;
  currency: CurrencyCode;
  tickets: { id: string; publicCode: string; batchName: string; netMinor: string }[];
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(requestRefundAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const total = useMemo(
    () => tickets.filter((t) => selected.has(t.id)).reduce((a, t) => a + BigInt(t.netMinor), 0n),
    [selected, tickets],
  );

  if (state.ok) return <Alert tone="success">{state.message}</Alert>;

  return (
    <form
      className="space-y-4"
      noValidate
      // Submissão manual: evita a reposição automática do formulário, que desmarcaria os bilhetes escolhidos.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <input type="hidden" name="orderCode" value={code} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {accessToken && <input type="hidden" name="k" value={accessToken} />}
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Que bilhetes quer devolver?</legend>
        <ul className="divide-y divide-divider rounded-xl border border-divider bg-surface-lowest">
          {tickets.map((t) => (
            <li key={t.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-surface-low">
                <input
                  type="checkbox"
                  name="ticketIds"
                  value={t.id}
                  checked={selected.has(t.id)}
                  onChange={() =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (next.has(t.id)) next.delete(t.id);
                      else next.add(t.id);
                      return next;
                    })
                  }
                  className="h-4 w-4 accent-[var(--color-brand)]"
                  aria-label={`${t.publicCode} — ${t.batchName}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-xs">{t.publicCode}</span>
                  <span className="block text-xs text-muted">{t.batchName}</span>
                </span>
                <span className="tabular font-semibold">{fmtMoney(BigInt(t.netMinor), currency)}</span>
              </label>
            </li>
          ))}
        </ul>
        {err.ticketIds && <p className="mt-1.5 text-xs font-medium text-danger-ink">{err.ticketIds}</p>}
      </fieldset>
      <Field label="Motivo" name="reason" error={err.reason} hint="Explique brevemente porque pede o reembolso.">
        <Textarea id="reason" name="reason" maxLength={500} required defaultValue={v.reason} invalid={!!err.reason} />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-on-surface-variant">
          Valor a devolver: <span className="tabular font-semibold text-on-surface">{fmtMoney(total, currency)}</span>
        </p>
        <Button type="submit" variant="secondary" disabled={pending || selected.size === 0}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Undo2 className="h-4 w-4" aria-hidden />}
          Pedir reembolso
        </Button>
      </div>
      <p className="text-xs text-muted">
        Os bilhetes continuam válidos até a equipa decidir. Se o reembolso for aprovado, deixam de dar entrada.
      </p>
    </form>
  );
}
