"use client";

import { Check, Loader2, RotateCcw } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Textarea } from "@/shared/ui/primitives";
import { approvePayoutAction, rejectPayoutAction, retryPayoutAction } from "./actions";

export function DecidePayoutForms({ payoutId, summary, canApprove }: { payoutId: string; summary: string; canApprove: boolean }) {
  const [approveState, approve, approving] = useActionState(approvePayoutAction, initialActionState);
  const [rejectState, reject, rejecting] = useActionState(rejectPayoutAction, initialActionState);
  const err = rejectState.fieldErrors ?? {};
  // Em caso de sucesso a ação redireciona; aqui só chegam erros.
  const message = approveState.message ? approveState : rejectState.message && !rejectState.fieldErrors ? rejectState : null;
  const id = `reason-${payoutId}`;
  return (
    <div className="space-y-3">
      {message && <Alert tone={message.ok ? "success" : "danger"}>{message.message}</Alert>}
      {canApprove && (
        <form
          action={approve}
          onSubmit={(e) => {
            if (!window.confirm(`Aprovar e transferir ${summary}?`)) e.preventDefault();
          }}
        >
          <input type="hidden" name="payoutId" value={payoutId} />
          <Button type="submit" disabled={approving || rejecting}>
            {approving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
            Aprovar e transferir
          </Button>
        </form>
      )}
      <details className="rounded-xl border border-divider bg-surface-lowest px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Recusar (com motivo)</summary>
        <form action={reject} className="mt-3 space-y-3" noValidate>
          <input type="hidden" name="payoutId" value={payoutId} />
          <Field label="Motivo da recusa" name={id} error={err.reason} hint="A organização vê este texto na carteira.">
            <Textarea id={id} name="reason" maxLength={300} required defaultValue={rejectState.values?.reason} invalid={!!err.reason} />
          </Field>
          <Button type="submit" variant="secondary" disabled={approving || rejecting}>
            {rejecting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Recusar levantamento
          </Button>
        </form>
      </details>
    </div>
  );
}

export function RetryPayoutButton({ payoutId }: { payoutId: string }) {
  const [state, action, pending] = useActionState(retryPayoutAction, initialActionState);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="payoutId" value={payoutId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />}
        Tentar novamente
      </Button>
      {state.message && <p className={`text-xs ${state.ok ? "text-success-ink" : "text-danger-ink"}`}>{state.message}</p>}
    </form>
  );
}
