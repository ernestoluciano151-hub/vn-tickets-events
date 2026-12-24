"use client";

import { Loader2 } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input } from "@/shared/ui/primitives";
import { acceptInvitationAction } from "./actions";

export function AcceptInvitationForm({
  token,
  email,
  defaultName,
  hasAccount,
}: {
  token: string;
  email: string;
  defaultName: string;
  hasAccount: boolean;
}) {
  const [state, action, pending] = useActionState(acceptInvitationAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="token" value={token} />
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Email (login)" name="email">
        <Input id="email" name="email" type="email" value={email} readOnly autoComplete="username" className="bg-surface-low" />
      </Field>
      {!hasAccount && (
        <Field label="Nome completo" name="name" error={err.name}>
          <Input id="name" name="name" required autoComplete="name" defaultValue={state.values?.name ?? defaultName} invalid={!!err.name} />
        </Field>
      )}
      <Field
        label={hasAccount ? "Password da sua conta" : "Defina a sua password"}
        name="password"
        error={err.password}
        hint={hasAccount ? "Já tem conta com este email: confirme com a password atual." : "Mínimo 12 caracteres. Só você a conhece."}
      >
        <Input
          id="password"
          name="password"
          type="password"
          required
          minLength={hasAccount ? undefined : 12}
          autoComplete={hasAccount ? "current-password" : "new-password"}
          invalid={!!err.password}
        />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {hasAccount ? "Aceitar e entrar" : "Criar conta e entrar"}
      </Button>
    </form>
  );
}
