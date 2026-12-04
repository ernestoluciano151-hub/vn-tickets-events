"use client";

import { Loader2, LockKeyhole } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Textarea } from "@/shared/ui/primitives";
import { extendTrialAction, reactivateOrganizationAction, stepUpAction, suspendOrganizationAction } from "./actions";

export function StepUpForm({ returnTo }: { returnTo: string }) {
  const [state, action, pending] = useActionState(stepUpAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <input type="hidden" name="voltar" value={returnTo} />
      <div>
        <span className="mb-3 grid h-11 w-11 place-items-center rounded-xl bg-navy text-white">
          <LockKeyhole className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="text-2xl font-bold">Confirmar identidade</h1>
        <p className="mt-1 text-sm text-on-surface-variant">
          A área de plataforma pede um código da app autenticadora a cada 60 minutos.
        </p>
      </div>
      {state.message && !err.code && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Código" name="code" error={err.code} hint="Ou um código de recuperação.">
        <Input
          id="code"
          name="code"
          autoComplete="one-time-code"
          maxLength={16}
          required
          autoFocus
          spellCheck={false}
          className="font-mono text-lg tracking-[0.3em]"
          invalid={!!err.code}
        />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Confirmar
      </Button>
    </form>
  );
}

function ReasonField({ error, defaultValue }: { error?: string; defaultValue?: string }) {
  return (
    <Field label="Motivo (fica na auditoria)" name="reason" error={error}>
      <Textarea id="reason" name="reason" required maxLength={500} defaultValue={defaultValue} invalid={!!error} />
    </Field>
  );
}

export function SuspendOrgForm({ organizationId }: { organizationId: string }) {
  const [state, action, pending] = useActionState(suspendOrganizationAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="organizationId" value={organizationId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <p className="text-sm text-on-surface-variant">
        Os membros perdem o acesso de imediato (backoffice, check-in e terminais offline). Os dados não são apagados.
      </p>
      <ReasonField error={err.reason} defaultValue={state.ok ? "" : state.values?.reason} />
      <Button type="submit" variant="danger" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Suspender organização
      </Button>
    </form>
  );
}

export function ReactivateOrgForm({ organizationId }: { organizationId: string }) {
  const [state, action, pending] = useActionState(reactivateOrganizationAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="organizationId" value={organizationId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <ReasonField error={err.reason} defaultValue={state.ok ? "" : state.values?.reason} />
      <Button type="submit" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Reativar organização
      </Button>
    </form>
  );
}

export function ExtendTrialForm({ organizationId }: { organizationId: string }) {
  const [state, action, pending] = useActionState(extendTrialAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="organizationId" value={organizationId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <Field label="Dias a acrescentar" name="days" error={err.days} hint="Entre 1 e 90.">
        <Input id="days" name="days" type="number" min={1} max={90} required defaultValue={state.values?.days ?? "14"} invalid={!!err.days} className="max-w-32" />
      </Field>
      <ReasonField error={err.reason} defaultValue={state.ok ? "" : state.values?.reason} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Prolongar período experimental
      </Button>
    </form>
  );
}
