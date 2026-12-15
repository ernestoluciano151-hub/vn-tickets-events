"use client";

import { Banknote, Landmark, Loader2, X } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import type { CurrencyCode } from "@/shared/domain/money";
import { fmtMoney } from "@/shared/ui/format";
import { Alert, Button, Field, Input } from "@/shared/ui/primitives";
import { cancelPayoutAction, requestPayoutAction, setPayoutAccountAction } from "./actions";

export function PayoutAccountForm({ currency, holderName, hasAccount }: { currency: CurrencyCode; holderName?: string; hasAccount: boolean }) {
  const [state, action, pending] = useActionState(setPayoutAccountAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const id = (name: string) => `${name}-${currency}`;
  return (
    <form
      action={action}
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        if (hasAccount && !window.confirm("Mudar a conta de destino? Os levantamentos ficam bloqueados durante 24 horas.")) e.preventDefault();
      }}
    >
      {state.message && (state.ok || !state.fieldErrors) && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <input type="hidden" name="currency" value={currency} />
      <Field label="Titular da conta" name={id("holderName")} error={err.holderName}>
        <Input
          id={id("holderName")}
          name="holderName"
          maxLength={120}
          autoComplete="organization"
          defaultValue={v.holderName ?? holderName}
          invalid={!!err.holderName}
        />
      </Field>
      <Field
        label="IBAN"
        name={id("iban")}
        error={err.iban}
        hint={currency === "AOA" ? "IBAN angolano (AO06…). Só guardamos os últimos 4 dígitos." : "IBAN da conta em euros. Só guardamos os últimos 4 dígitos."}
      >
        <Input
          id={id("iban")}
          name="iban"
          maxLength={50}
          autoComplete="off"
          spellCheck={false}
          placeholder={currency === "AOA" ? "AO06 0000 0000 0000 0000 0000 0" : "PT50 0000 0000 0000 0000 0000 0"}
          className="font-mono"
          invalid={!!err.iban}
        />
      </Field>
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Landmark className="h-4 w-4" aria-hidden />}
        {hasAccount ? "Mudar conta" : "Guardar conta"}
      </Button>
    </form>
  );
}

export function RequestPayoutForm({
  currency,
  availableMinor,
  minMinor,
  ibanMasked,
  idempotencyKey,
}: {
  currency: CurrencyCode;
  availableMinor: string;
  minMinor: string;
  ibanMasked: string;
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(requestPayoutAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const available = BigInt(availableMinor);
  const id = `amount-${currency}`;
  return (
    <form
      action={action}
      className="space-y-3"
      noValidate
      key={idempotencyKey}
      onSubmit={(e) => {
        const raw = (new FormData(e.currentTarget).get("amount") as string | null)?.trim();
        const what = raw ? `${raw} ${currency}` : fmtMoney(available, currency);
        if (!window.confirm(`Pedir o levantamento de ${what} para ${ibanMasked}?`)) e.preventDefault();
      }}
    >
      {state.message && (state.ok || !state.fieldErrors) && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <input type="hidden" name="currency" value={currency} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <Field
        label={`Valor a levantar (${currency})`}
        name={id}
        error={err.amount}
        hint={`Vazio = todo o disponível (${fmtMoney(available, currency)}). Mínimo ${fmtMoney(BigInt(minMinor), currency)}.`}
      >
        <Input id={id} name="amount" inputMode="decimal" placeholder={fmtMoney(available, currency)} defaultValue={v.amount} invalid={!!err.amount} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Banknote className="h-4 w-4" aria-hidden />}
        Pedir levantamento para {ibanMasked}
      </Button>
    </form>
  );
}

export function CancelPayoutButton({ payoutId }: { payoutId: string }) {
  const [state, action, pending] = useActionState(cancelPayoutAction, initialActionState);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Cancelar este pedido de levantamento?")) e.preventDefault();
      }}
    >
      <input type="hidden" name="payoutId" value={payoutId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <X className="h-4 w-4" aria-hidden />}
        Cancelar pedido
      </Button>
      {state.message && !state.ok && <p className="mt-1 text-xs text-danger-ink">{state.message}</p>}
    </form>
  );
}
