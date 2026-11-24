"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Select } from "@/shared/ui/primitives";
import { loginAction, registerAction } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Entrar</h1>
        <p className="mt-1 text-sm text-on-surface-variant">Backoffice de organizadores e equipas de portaria.</p>
      </div>
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Email" name="email" error={err.email}>
        <Input id="email" name="email" type="email" autoComplete="username" required defaultValue={state.values?.email} invalid={!!err.email} />
      </Field>
      <Field label="Password" name="password" error={err.password}>
        <Input id="password" name="password" type="password" autoComplete="current-password" required invalid={!!err.password} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Entrar
      </Button>
      <p className="text-center text-sm text-on-surface-variant">
        Ainda não tem conta?{" "}
        <Link href="/registar" className="font-semibold text-brand hover:underline">
          Criar organização
        </Link>
      </p>
    </form>
  );
}

export function RegisterForm() {
  const [state, action, pending] = useActionState(registerAction, initialActionState);
  const err = state.fieldErrors ?? {};
  const v = state.values ?? {};
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Criar organização</h1>
        <p className="mt-1 text-sm text-on-surface-variant">Período experimental de 30 dias. Sem cartão.</p>
      </div>
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Nome da organização" name="organizationName" error={err.organizationName}>
        <Input id="organizationName" name="organizationName" required defaultValue={v.organizationName} invalid={!!err.organizationName} />
      </Field>
      <Field label="País de operação" name="country" error={err.country} hint="Define a moeda-base (AOA ou EUR).">
        <Select id="country" name="country" defaultValue={v.country ?? "AO"}>
          <option value="AO">Angola (AOA)</option>
          <option value="PT">Portugal (EUR)</option>
        </Select>
      </Field>
      <Field label="O seu nome" name="name" error={err.name}>
        <Input id="name" name="name" autoComplete="name" required defaultValue={v.name} invalid={!!err.name} />
      </Field>
      <Field label="Email" name="email" error={err.email}>
        <Input id="email" name="email" type="email" autoComplete="email" required defaultValue={v.email} invalid={!!err.email} />
      </Field>
      <Field label="Password" name="password" error={err.password} hint="Mínimo 12 caracteres.">
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={12} required invalid={!!err.password} />
      </Field>
      <Button type="submit" variant="accent" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Criar conta
      </Button>
      <p className="text-center text-sm text-on-surface-variant">
        Já tem conta?{" "}
        <Link href="/entrar" className="font-semibold text-brand hover:underline">
          Entrar
        </Link>
      </p>
    </form>
  );
}
