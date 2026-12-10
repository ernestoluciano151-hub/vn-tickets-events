"use client";

import { KeyRound, Loader2 } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Select } from "@/shared/ui/primitives";
import { issueShiftPinAction, revokeShiftPinAction } from "./actions";

export function IssueShiftPinForm({
  events,
  operators,
}: {
  events: { id: string; title: string }[];
  operators: { userId: string; name: string; roleLabel: string; gateName: string | null }[];
}) {
  const [state, action, pending] = useActionState(issueShiftPinAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const issued = state.ok ? state.data : undefined;
  return (
    <div className="space-y-4">
      {issued && (
        <div className="rounded-2xl border-2 border-brand bg-brand/5 p-5 text-center" role="status" aria-live="polite">
          <p className="label-caps">PIN provisório atribuído</p>
          <p className="my-2 font-mono text-4xl font-bold tracking-[0.2em] text-navy" data-testid="issued-pin">
            {issued.pin}
          </p>
          <p className="text-sm font-semibold">{issued.operatorName}</p>
          <p className="text-xs text-on-surface-variant">
            {issued.eventTitle} · válido até{" "}
            {new Date(issued.expiresAt).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })}
          </p>
          <p className="mt-3 text-xs text-warning-ink">
            Só é mostrado agora. Entregue-o em mão ao operador; um PIN novo substitui este.
          </p>
        </div>
      )}
      {state.message && !state.ok && <Alert tone="danger">{state.message}</Alert>}
      <form action={action} className="space-y-4" noValidate>
        <Field label="Evento" name="eventId" error={err.eventId}>
          <Select id="eventId" name="eventId" defaultValue={v.eventId} invalid={!!err.eventId} required>
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Operador" name="userId" error={err.userId} hint="Membros que podem validar bilhetes.">
          <Select id="userId" name="userId" defaultValue={v.userId} invalid={!!err.userId} required>
            {operators.map((o) => (
              <option key={o.userId} value={o.userId}>
                {o.name} — {o.roleLabel}
                {o.gateName ? ` · ${o.gateName}` : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="accent" disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
          Gerar PIN de turno
        </Button>
      </form>
    </div>
  );
}

export function RevokeShiftPinButton({ pinId, operatorName }: { pinId: string; operatorName: string }) {
  const [state, action, pending] = useActionState(revokeShiftPinAction, initialActionState);
  return (
    <form
      action={action}
      className="flex flex-col items-end gap-1"
      onSubmit={(e) => {
        if (!window.confirm(`Revogar o PIN de ${operatorName}? Se estiver em turno num terminal, o terminal fica bloqueado.`)) {
          e.preventDefault();
        }
      }}
    >
      <input type="hidden" name="pinId" value={pinId} />
      <Button type="submit" variant="secondary" disabled={pending} className="px-3 py-1.5 text-xs" aria-label={`Revogar o PIN de ${operatorName}`}>
        {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />} Revogar
      </Button>
      {state.message && !state.ok && <span className="text-xs text-danger-ink">{state.message}</span>}
    </form>
  );
}
