"use client";

import { KeyRound, Loader2, MailCheck } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Select } from "@/shared/ui/primitives";
import {
  cancelLoginChallengeAction,
  loginAction,
  registerAction,
  requestPasswordResetAction,
  resetPasswordAction,
  verifyLoginAction,
} from "./actions";

export function LoginForm({ notice }: { notice?: string }) {
  const [state, action, pending] = useActionState(loginAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Entrar</h1>
        <p className="mt-1 text-sm text-on-surface-variant">Backoffice de organizadores e equipas de portaria.</p>
      </div>
      {notice && !state.message && <Alert tone="success">{notice}</Alert>}
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Email" name="email" error={err.email}>
        <Input id="email" name="email" type="email" autoComplete="username" required defaultValue={state.values?.email} invalid={!!err.email} />
      </Field>
      <Field label="Password" name="password" error={err.password}>
        <Input id="password" name="password" type="password" autoComplete="current-password" required invalid={!!err.password} />
      </Field>
      <p className="-mt-2 text-right text-sm">
        <Link href="/recuperar" className="font-semibold text-brand hover:underline">
          Esqueceu-se da password?
        </Link>
      </p>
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

export function VerifyLoginForm() {
  const [state, action, pending] = useActionState(verifyLoginAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <div className="glass space-y-4 p-6">
      <form action={action} className="space-y-4" noValidate>
        <div>
          <span className="mb-3 grid h-11 w-11 place-items-center rounded-xl bg-brand/10 text-brand">
            <KeyRound className="h-5 w-5" aria-hidden />
          </span>
          <h1 className="text-2xl font-bold">Verificação em dois passos</h1>
          <p className="mt-1 text-sm text-on-surface-variant">
            Introduza o código de 6 dígitos da sua app autenticadora.
          </p>
        </div>
        {state.message && !err.code && <Alert tone="danger">{state.message}</Alert>}
        <Field label="Código" name="code" error={err.code} hint="Sem acesso à app? Use um dos seus códigos de recuperação (ex.: ABCDE-12345).">
          <Input
            id="code"
            name="code"
            inputMode="text"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={16}
            required
            autoFocus
            className="font-mono text-lg tracking-[0.3em]"
            invalid={!!err.code}
          />
        </Field>
        <Button type="submit" className="w-full" disabled={pending}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Verificar
        </Button>
      </form>
      <form action={cancelLoginChallengeAction}>
        <button type="submit" className="w-full text-center text-sm font-semibold text-brand hover:underline">
          Voltar ao início de sessão
        </button>
      </form>
    </div>
  );
}

export function ForgotPasswordForm({ simulated }: { simulated: boolean }) {
  const [state, action, pending] = useActionState(requestPasswordResetAction, initialActionState);
  const err = state.fieldErrors ?? {};
  if (state.ok) {
    return (
      <div className="glass space-y-4 p-6" role="status">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-success/10 text-success-ink">
          <MailCheck className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="text-2xl font-bold">Verifique o seu email</h1>
        <p className="text-sm text-on-surface-variant">{state.message}</p>
        {simulated && (
          <Alert tone="warning" title="Modo simulado">
            Nenhum email é enviado de verdade: a mensagem fica na caixa de correio da plataforma.
          </Alert>
        )}
        <Link href="/entrar" className="block text-center text-sm font-semibold text-brand hover:underline">
          Voltar ao início de sessão
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Recuperar a password</h1>
        <p className="mt-1 text-sm text-on-surface-variant">
          Indique o email da conta. Enviamos um link para definir uma nova password.
        </p>
      </div>
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field label="Email" name="email" error={err.email}>
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus defaultValue={state.values?.email} invalid={!!err.email} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Enviar link
      </Button>
      <p className="text-center text-sm text-on-surface-variant">
        Lembrou-se?{" "}
        <Link href="/entrar" className="font-semibold text-brand hover:underline">
          Entrar
        </Link>
      </p>
    </form>
  );
}

export function ResetPasswordForm({ token, email }: { token: string; email: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, initialActionState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="glass space-y-4 p-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Nova password</h1>
        <p className="mt-1 text-sm text-on-surface-variant">
          Para a conta <span className="font-semibold text-on-surface">{email}</span>. Todas as sessões abertas serão terminadas.
        </p>
      </div>
      {state.message && !err.password && !err.confirm && <Alert tone="danger">{state.message}</Alert>}
      <input type="hidden" name="token" value={token} />
      {/* Ajuda os gestores de passwords a associar a nova password à conta certa. */}
      <input type="text" name="username" value={email} autoComplete="username" readOnly hidden />
      <Field label="Nova password" name="password" error={err.password} hint="Mínimo 12 caracteres.">
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={12} required autoFocus invalid={!!err.password} />
      </Field>
      <Field label="Repetir a password" name="confirm" error={err.confirm}>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={12} required invalid={!!err.confirm} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Guardar password
      </Button>
    </form>
  );
}
