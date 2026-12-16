"use client";

import { ArrowRight, CreditCard, Loader2, RefreshCw, RotateCcw, XCircle } from "lucide-react";
import { useActionState } from "react";
import { type ActionState, initialActionState } from "@/shared/application/action-state";
import { Alert, Button } from "@/shared/ui/primitives";
import { cancelSubscriptionAction, payOverdueAction, planAction, verifyChargeAction } from "./actions";

function Feedback({ state }: { state: ActionState }) {
  if (!state.message) return null;
  return <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>;
}

export function PlanButton({
  mode,
  plan,
  interval,
  idempotencyKey,
  label,
  confirmMessage,
  variant = "secondary",
}: {
  mode: "subscribe" | "change";
  plan: string;
  interval: string;
  idempotencyKey: string;
  label: string;
  confirmMessage: string;
  variant?: "primary" | "secondary";
}) {
  const [state, action, pending] = useActionState(planAction, initialActionState);
  return (
    // Sem `key`: uma recusa do pagamento revalida a página e a mensagem tem de sobreviver; a chave nova chega pelo valor do campo.
    <form
      action={action}
      className="space-y-3"
      onSubmit={(e) => {
        if (!window.confirm(confirmMessage)) e.preventDefault();
      }}
    >
      <Feedback state={state} />
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="plan" value={plan} />
      <input type="hidden" name="interval" value={interval} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <Button type="submit" variant={variant} className="w-full" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ArrowRight className="h-4 w-4" aria-hidden />}
        {label}
      </Button>
    </form>
  );
}

export function CancelSubscriptionButton({ cancel, periodEndLabel }: { cancel: boolean; periodEndLabel: string }) {
  const [state, action, pending] = useActionState(cancelSubscriptionAction, initialActionState);
  return (
    <form
      action={action}
      className="space-y-3"
      onSubmit={(e) => {
        const msg = cancel
          ? `Cancelar a subscrição? Tudo continua a funcionar até ${periodEndLabel}; depois a bilheteira pública fecha.`
          : "Retomar a subscrição? Volta a renovar automaticamente.";
        if (!window.confirm(msg)) e.preventDefault();
      }}
    >
      <Feedback state={state} />
      <input type="hidden" name="cancel" value={String(cancel)} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : cancel ? <XCircle className="h-4 w-4" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />}
        {cancel ? "Cancelar no fim do período" : "Retomar subscrição"}
      </Button>
    </form>
  );
}

export function PayOverdueButton({ amountLabel }: { amountLabel: string }) {
  const [state, action, pending] = useActionState(payOverdueAction, initialActionState);
  return (
    <form
      action={action}
      className="space-y-3"
      onSubmit={(e) => {
        if (!window.confirm(`Pagar agora a renovação (${amountLabel})?`)) e.preventDefault();
      }}
    >
      <Feedback state={state} />
      <Button type="submit" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CreditCard className="h-4 w-4" aria-hidden />}
        Pagar agora ({amountLabel})
      </Button>
    </form>
  );
}

export function VerifyChargeButton() {
  const [state, action, pending] = useActionState(verifyChargeAction, initialActionState);
  return (
    <form action={action} className="space-y-3">
      <Feedback state={state} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
        Verificar pagamento
      </Button>
    </form>
  );
}
