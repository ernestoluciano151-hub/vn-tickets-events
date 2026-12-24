"use client";

import { Loader2, Plus } from "lucide-react";
import { useActionState, useState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Select } from "@/shared/ui/primitives";
import { createCouponAction, setCouponActiveAction, updateCouponAction } from "./actions";

export function CreateCouponForm({
  eventId,
  currency,
  batches,
}: {
  eventId: string;
  currency: string;
  batches: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(createCouponAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const [type, setType] = useState(v.type ?? "PERCENTAGE");
  return (
    <form action={action} className="space-y-4" noValidate key={state.ok ? `ok-${state.message}` : "form"}>
      <input type="hidden" name="eventId" value={eventId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Código" name="code" error={err.code} hint="3 a 30 letras, números ou hífen. O comprador escreve-o no checkout.">
          <Input
            id="code"
            name="code"
            placeholder="EX.: EARLY20"
            maxLength={30}
            autoComplete="off"
            spellCheck={false}
            className="font-mono uppercase"
            required
            defaultValue={v.code}
            invalid={!!err.code}
          />
        </Field>
        <Field label="Descrição interna (opcional)" name="description" error={err.description} hint="Só a equipa vê. Ex.: Oradores convidados.">
          <Input id="description" name="description" maxLength={80} defaultValue={v.description} invalid={!!err.description} />
        </Field>
        <Field label="Tipo de desconto" name="type" error={err.type}>
          <Select id="type" name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="PERCENTAGE">Percentagem (%)</option>
            <option value="FIXED_AMOUNT">Valor fixo ({currency})</option>
          </Select>
        </Field>
        <Field
          label={type === "PERCENTAGE" ? "Desconto (%)" : `Desconto (${currency})`}
          name="value"
          error={err.value}
          hint={type === "PERCENTAGE" ? "Entre 0,01 e 99,99." : "Aplicado uma vez por pedido, até ao valor dos bilhetes abrangidos."}
        >
          <Input
            id="value"
            name="value"
            inputMode="decimal"
            placeholder={type === "PERCENTAGE" ? "20" : "5000,00"}
            required
            defaultValue={v.value}
            invalid={!!err.value}
          />
        </Field>
        <Field label="Limite de utilizações" name="maxRedemptions" error={err.maxRedemptions} hint="Cada pedido conta uma utilização.">
          <Input
            id="maxRedemptions"
            name="maxRedemptions"
            type="number"
            min={1}
            inputMode="numeric"
            required
            defaultValue={v.maxRedemptions ?? "100"}
            invalid={!!err.maxRedemptions}
          />
        </Field>
        <Field label="Válido até (opcional)" name="expiresAtLocal" error={err.expiresAtLocal} hint="Hora local do evento. Vazio = sem prazo.">
          <Input id="expiresAtLocal" name="expiresAtLocal" type="datetime-local" defaultValue={v.expiresAtLocal} invalid={!!err.expiresAtLocal} />
        </Field>
      </div>
      {batches.length > 0 && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Lotes abrangidos</legend>
          <p className="mb-2 text-xs text-muted">Sem nenhum selecionado, o cupão aplica-se a todos os lotes do evento.</p>
          <div className="flex flex-wrap gap-2">
            {batches.map((b) => (
              <label
                key={b.id}
                className="flex cursor-pointer items-center gap-2 rounded-xl border border-divider bg-surface-lowest px-3 py-2 text-sm has-[:checked]:border-brand has-[:checked]:bg-brand/5"
              >
                <input type="checkbox" name="batchIds" value={b.id} className="h-4 w-4 accent-[var(--color-brand)]" />
                {b.name}
              </label>
            ))}
          </div>
          {err.batchIds && <p className="mt-1 text-xs text-danger-ink">{err.batchIds}</p>}
        </fieldset>
      )}
      <p className="text-xs text-muted">Depois de criado, o tipo, o valor e os lotes não mudam. O limite e a validade podem ser ajustados.</p>
      <Button type="submit" variant="accent" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />} Criar cupão
      </Button>
    </form>
  );
}

export function EditCouponForm({
  eventId,
  couponId,
  code,
  maxRedemptions,
  expiresAtLocal,
}: {
  eventId: string;
  couponId: string;
  code: string;
  maxRedemptions: number;
  expiresAtLocal: string;
}) {
  const [state, action, pending] = useActionState(updateCouponAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const id = (f: string) => `${f}-${couponId}`;
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="couponId" value={couponId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Limite de utilizações" name={id("maxRedemptions")} error={err.maxRedemptions}>
          <Input
            id={id("maxRedemptions")}
            name="maxRedemptions"
            type="number"
            min={1}
            inputMode="numeric"
            defaultValue={v.maxRedemptions ?? String(maxRedemptions)}
            invalid={!!err.maxRedemptions}
            aria-describedby={err.maxRedemptions ? `${id("maxRedemptions")}-error` : undefined}
          />
        </Field>
        <Field label="Válido até (vazio = sem prazo)" name={id("expiresAtLocal")} error={err.expiresAtLocal}>
          <Input
            id={id("expiresAtLocal")}
            name="expiresAtLocal"
            type="datetime-local"
            defaultValue={v.expiresAtLocal ?? expiresAtLocal}
            invalid={!!err.expiresAtLocal}
            aria-describedby={err.expiresAtLocal ? `${id("expiresAtLocal")}-error` : undefined}
          />
        </Field>
      </div>
      <Button type="submit" variant="secondary" disabled={pending} aria-label={`Guardar alterações do cupão ${code}`}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Guardar
      </Button>
    </form>
  );
}

export function CouponActiveToggle({ eventId, couponId, code, active }: { eventId: string; couponId: string; code: string; active: boolean }) {
  const [state, action, pending] = useActionState(setCouponActiveAction, initialActionState);
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="couponId" value={couponId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <Button
        type="submit"
        variant={active ? "secondary" : "accent"}
        disabled={pending}
        className="px-3 py-1.5 text-xs"
        aria-label={`${active ? "Desativar" : "Ativar"} o cupão ${code}`}
      >
        {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />} {active ? "Desativar" : "Ativar"}
      </Button>
      {state.message && !state.ok && <span className="text-xs text-danger-ink">{state.message}</span>}
    </form>
  );
}
