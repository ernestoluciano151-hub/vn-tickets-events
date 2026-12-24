"use client";

import { Loader2, Plus } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { SUPPORTED_TIMEZONES } from "@/shared/domain/time";
import { Alert, Button, Field, Input, Select, Textarea } from "@/shared/ui/primitives";
import {
  createBatchAction,
  createEventAction,
  createGateAction,
  publishEventAction,
  setBatchStatusAction,
} from "./actions";

export function CreateEventForm({ defaultCountry, defaultCurrency }: { defaultCountry: "AO" | "PT"; defaultCurrency: "AOA" | "EUR" }) {
  const [state, action, pending] = useActionState(createEventAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.values ?? {};
  return (
    <form action={action} className="glass space-y-6 p-6" noValidate>
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <fieldset className="space-y-4">
        <legend className="mb-2 font-display text-lg font-semibold">Dados gerais</legend>
        <Field label="Nome oficial do evento" name="title" error={err.title}>
          <Input id="title" name="title" required defaultValue={v.title} invalid={!!err.title} />
        </Field>
        <Field label="Descrição (opcional)" name="description" error={err.description}>
          <Textarea id="description" name="description" defaultValue={v.description} invalid={!!err.description} />
        </Field>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 font-display text-lg font-semibold sm:col-span-2">Local</legend>
        <Field label="Recinto" name="venueName" error={err.venueName}>
          <Input id="venueName" name="venueName" required defaultValue={v.venueName} invalid={!!err.venueName} />
        </Field>
        <Field label="Cidade" name="city" error={err.city}>
          <Input id="city" name="city" required defaultValue={v.city} invalid={!!err.city} />
        </Field>
        <Field label="Morada (opcional)" name="venueAddress" error={err.venueAddress}>
          <Input id="venueAddress" name="venueAddress" defaultValue={v.venueAddress} />
        </Field>
        <Field label="País" name="country" error={err.country}>
          <Select id="country" name="country" defaultValue={v.country ?? defaultCountry}>
            <option value="AO">Angola</option>
            <option value="PT">Portugal</option>
          </Select>
        </Field>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 font-display text-lg font-semibold sm:col-span-2">Datas, capacidade e moeda</legend>
        <Field label="Fuso horário do evento" name="timezone" error={err.timezone} hint="As datas são introduzidas na hora local do evento.">
          <Select id="timezone" name="timezone" defaultValue={v.timezone ?? (defaultCountry === "AO" ? "Africa/Luanda" : "Europe/Lisbon")}>
            {SUPPORTED_TIMEZONES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Moeda de venda" name="currency" error={err.currency}>
          <Select id="currency" name="currency" defaultValue={v.currency ?? defaultCurrency}>
            <option value="AOA">Kwanza (AOA)</option>
            <option value="EUR">Euro (EUR)</option>
          </Select>
        </Field>
        <Field label="Início" name="startsAtLocal" error={err.startsAtLocal}>
          <Input id="startsAtLocal" name="startsAtLocal" type="datetime-local" required defaultValue={v.startsAtLocal} invalid={!!err.startsAtLocal} />
        </Field>
        <Field label="Fim" name="endsAtLocal" error={err.endsAtLocal}>
          <Input id="endsAtLocal" name="endsAtLocal" type="datetime-local" required defaultValue={v.endsAtLocal} invalid={!!err.endsAtLocal} />
        </Field>
        <Field label="Lotação máxima" name="capacity" error={err.capacity}>
          <Input id="capacity" name="capacity" type="number" min={1} inputMode="numeric" required defaultValue={v.capacity} invalid={!!err.capacity} />
        </Field>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" variant="accent" disabled={pending}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Criar evento em rascunho
        </Button>
      </div>
    </form>
  );
}

export function CreateBatchForm({ eventId, currency }: { eventId: string; currency: string }) {
  const [state, action, pending] = useActionState(createBatchAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  return (
    <form action={action} className="space-y-3" noValidate key={state.ok ? "reset" : "form"}>
      <input type="hidden" name="eventId" value={eventId} />
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nome do lote" name="name" error={err.name}>
          <Input id="name" name="name" placeholder="Ex.: Early Bird" required defaultValue={v.name} invalid={!!err.name} />
        </Field>
        <Field label={`Preço (${currency})`} name="price" error={err.price}>
          <Input id="price" name="price" inputMode="decimal" placeholder="95,00" required defaultValue={v.price} invalid={!!err.price} />
        </Field>
        <Field label="Quantidade" name="quantityTotal" error={err.quantityTotal}>
          <Input id="quantityTotal" name="quantityTotal" type="number" min={1} required defaultValue={v.quantityTotal} invalid={!!err.quantityTotal} />
        </Field>
        <Field label="Máx. por pedido" name="maxPerOrder" error={err.maxPerOrder}>
          <Input id="maxPerOrder" name="maxPerOrder" type="number" min={1} max={50} defaultValue={v.maxPerOrder ?? "10"} />
        </Field>
      </div>
      <Field label="Descrição (opcional)" name="description" error={err.description}>
        <Input id="description" name="description" defaultValue={v.description} />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />} Adicionar lote
      </Button>
    </form>
  );
}

export function BatchStatusButtons({ eventId, batchId, status }: { eventId: string; batchId: string; status: string }) {
  const [state, action, pending] = useActionState(setBatchStatusAction, initialActionState);
  const options: { to: string; label: string; variant: "accent" | "secondary" | "danger" }[] = [];
  if (status === "DRAFT" || status === "PAUSED") options.push({ to: "ON_SALE", label: "Colocar à venda", variant: "accent" });
  if (status === "ON_SALE") options.push({ to: "PAUSED", label: "Pausar", variant: "secondary" });
  if (status !== "CLOSED") options.push({ to: "CLOSED", label: "Encerrar", variant: "danger" });
  if (options.length === 0) return null;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="batchId" value={batchId} />
      {options.map((o) => (
        <Button key={o.to} type="submit" name="to" value={o.to} variant={o.variant} className="px-3 py-1.5 text-xs" disabled={pending}>
          {o.label}
        </Button>
      ))}
      {state.message && !state.ok && <span className="text-xs text-danger-ink" role="alert">{state.message}</span>}
    </form>
  );
}

export function PublishButton({ eventId }: { eventId: string }) {
  const [state, action, pending] = useActionState(publishEventAction, initialActionState);
  return (
    <form action={action} className="flex flex-col items-end gap-2">
      <input type="hidden" name="eventId" value={eventId} />
      <Button type="submit" variant="accent" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Publicar evento
      </Button>
      {state.message && !state.ok && <span className="max-w-xs text-right text-xs text-danger-ink" role="alert">{state.message}</span>}
    </form>
  );
}

export function CreateGateForm({ eventId }: { eventId: string }) {
  const [state, action, pending] = useActionState(createGateAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-2" noValidate key={state.ok ? "reset" : "form"}>
      <input type="hidden" name="eventId" value={eventId} />
      <div className="flex gap-2">
        <label htmlFor="gate-name" className="sr-only">
          Nome da portaria
        </label>
        <Input id="gate-name" name="name" placeholder="Ex.: Portaria 01 — VIP Norte" required invalid={!!err._ || (!!state.message && !state.ok)} />
        <Button type="submit" variant="secondary" disabled={pending} aria-label="Adicionar portaria">
          <Plus className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {state.message && <p className={`text-xs ${state.ok ? "text-success-ink" : "text-danger-ink"}`}>{state.message}</p>}
    </form>
  );
}
