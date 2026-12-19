"use client";

import { Loader2, LockKeyhole } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Select, Textarea } from "@/shared/ui/primitives";
import {
  assignEnterpriseAction,
  endEnterpriseAction,
  extendTrialAction,
  reactivateOrganizationAction,
  stepUpAction,
  suspendOrganizationAction,
  updateEnterpriseAction,
} from "./actions";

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

export interface EnterpriseDefaults {
  contractReference: string;
  validUntil: string;
  interval: string;
  price: string;
  maxActiveEvents: string;
  maxGateTeam: string;
}

/** Atribuir o Enterprise ou alterar o contrato em vigor (ADR-0020). */
export function EnterpriseContractForm({
  organizationId,
  mode,
  currency,
  defaults,
  minDate,
  replaceNotice,
}: {
  organizationId: string;
  mode: "assign" | "update";
  currency: string;
  defaults: EnterpriseDefaults;
  minDate: string;
  /** Aviso quando há uma subscrição na aplicação que vai ser substituída. */
  replaceNotice?: string;
}) {
  const [state, action, pending] = useActionState(mode === "assign" ? assignEnterpriseAction : updateEnterpriseAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = (k: keyof EnterpriseDefaults) => (state.ok ? defaults[k] : (state.values?.[k] ?? defaults[k]));
  // As etiquetas apontam para o `name` do Field (ids iguais aos nomes): só um destes formulários aparece de cada vez.
  return (
    <form
      action={action}
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        if (mode === "assign" && replaceNotice && !window.confirm(`${replaceNotice} Atribuir o Enterprise?`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="organizationId" value={organizationId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      {mode === "assign" && replaceNotice && <Alert tone="warning">{replaceNotice}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Referência do contrato" name="contractReference" error={err.contractReference} hint="Número ou código do contrato assinado.">
          <Input id="contractReference" name="contractReference" required maxLength={60} defaultValue={v("contractReference")} invalid={!!err.contractReference} />
        </Field>
        <Field label="Válido até (inclusive)" name="validUntil" error={err.validUntil} hint="Hora da organização. Máximo 5 anos.">
          <Input id="validUntil" name="validUntil" type="date" required min={minDate} defaultValue={v("validUntil")} invalid={!!err.validUntil} />
        </Field>
        <Field label={`Valor acordado (${currency})`} name="price" error={err.price} hint="Informativo: não é cobrado na aplicação.">
          <Input id="price" name="price" inputMode="decimal" required maxLength={30} defaultValue={v("price")} invalid={!!err.price} />
        </Field>
        <Field label="Periodicidade do valor" name="interval" error={err.interval}>
          <Select id="interval" name="interval" defaultValue={v("interval")} invalid={!!err.interval}>
            <option value="MONTHLY">Por mês</option>
            <option value="ANNUAL">Por ano</option>
          </Select>
        </Field>
        <Field label="Eventos publicados em simultâneo" name="maxActiveEvents" error={err.maxActiveEvents} hint="Vazio = sem limite.">
          <Input id="maxActiveEvents" name="maxActiveEvents" type="number" min={1} defaultValue={v("maxActiveEvents")} invalid={!!err.maxActiveEvents} />
        </Field>
        <Field label="Equipa de portaria" name="maxGateTeam" error={err.maxGateTeam} hint="Vazio = sem limite. Conta convites pendentes.">
          <Input id="maxGateTeam" name="maxGateTeam" type="number" min={1} defaultValue={v("maxGateTeam")} invalid={!!err.maxGateTeam} />
        </Field>
      </div>
      <Field label="Motivo (fica na auditoria)" name="enterprise-reason" error={err.reason}>
        <Textarea id="enterprise-reason" name="reason" required maxLength={500} defaultValue={state.ok ? "" : state.values?.reason} invalid={!!err.reason} />
      </Field>
      <Button type="submit" variant={mode === "assign" ? "primary" : "secondary"} disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {mode === "assign" ? "Atribuir Enterprise" : "Guardar contrato"}
      </Button>
    </form>
  );
}

export function EndEnterpriseForm({ organizationId }: { organizationId: string }) {
  const [state, action, pending] = useActionState(endEnterpriseAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form
      action={action}
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        if (!window.confirm("Terminar já o contrato Enterprise? A bilheteira pública da organização fecha de imediato.")) e.preventDefault();
      }}
    >
      <input type="hidden" name="organizationId" value={organizationId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <p className="text-sm text-on-surface-variant">
        A bilheteira pública fecha e deixa de ser possível publicar eventos. O check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam. A
        organização pode depois subscrever um plano na aplicação.
      </p>
      <Field label="Motivo (fica na auditoria)" name="end-reason" error={err.reason}>
        <Textarea id="end-reason" name="reason" required maxLength={500} defaultValue={state.ok ? "" : state.values?.reason} invalid={!!err.reason} />
      </Field>
      <Button type="submit" variant="danger" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Terminar contrato agora
      </Button>
    </form>
  );
}
