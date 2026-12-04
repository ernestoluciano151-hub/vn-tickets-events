"use client";

import { Check, Copy, Download, Loader2, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { type ActionState, initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input } from "@/shared/ui/primitives";
import {
  confirmEnrollmentAction,
  disableMfaAction,
  regenerateCodesAction,
  revokeOtherSessionsAction,
  startEnrollmentAction,
} from "./actions";

function Spinner({ on }: { on: boolean }) {
  return on ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null;
}

function CodeInput({ error, label = "Código da app" }: { error?: string; label?: string }) {
  return (
    <Field label={label} name="code" error={error}>
      <Input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={16}
        required
        spellCheck={false}
        className="font-mono tracking-[0.25em]"
        invalid={!!error}
      />
    </Field>
  );
}

function PasswordInput({ error }: { error?: string }) {
  return (
    <Field label="Password atual" name="password" error={error}>
      <Input id="password" name="password" type="password" autoComplete="current-password" required invalid={!!error} />
    </Field>
  );
}

/** Mostra os códigos de recuperação uma única vez, com copiar e descarregar. */
export function RecoveryCodesPanel({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `VN TICKETS — códigos de recuperação (cada código funciona uma vez)\n\n${codes.join("\n")}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "vn-tickets-codigos-recuperacao.txt";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-4">
      <Alert tone="warning" title="Guarde estes códigos agora">
        Não voltam a ser mostrados. Cada código permite entrar uma vez se perder o acesso à app autenticadora.
      </Alert>
      <ul className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-low p-4 font-mono text-sm sm:grid-cols-2" aria-label="Códigos de recuperação">
        {codes.map((c) => (
          <li key={c} className="rounded-lg bg-surface-lowest px-3 py-2 text-center tracking-wider">
            {c}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          }}
        >
          {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copiados" : "Copiar"}
        </Button>
        <Button type="button" variant="secondary" onClick={download}>
          <Download className="h-4 w-4" aria-hidden /> Descarregar .txt
        </Button>
        <Button type="button" onClick={onDone}>
          Já guardei os códigos
        </Button>
      </div>
    </div>
  );
}

export function EnrollMfa() {
  const router = useRouter();
  const [start, startAction, starting] = useActionState(startEnrollmentAction, initialActionState);
  const [confirm, confirmAction, confirming] = useActionState(confirmEnrollmentAction, initialActionState);
  const err = confirm.fieldErrors ?? {};

  if (confirm.ok && confirm.data?.codes) {
    return (
      <div className="space-y-4">
        <Alert tone="success" title="Verificação em dois passos ativa">
          As outras sessões da sua conta foram terminadas.
        </Alert>
        <RecoveryCodesPanel codes={confirm.data.codes.split("\n")} onDone={() => router.refresh()} />
      </div>
    );
  }

  if (!start.ok || !start.data?.secret) {
    return (
      <form action={startAction} className="space-y-3">
        {start.message && <Alert tone="danger">{start.message}</Alert>}
        <p className="text-sm text-on-surface-variant">
          Use uma app autenticadora (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). Depois de ativar,
          o início de sessão pede a password e um código de 6 dígitos.
        </p>
        <Button type="submit" disabled={starting}>
          <Spinner on={starting} /> <ShieldCheck className="h-4 w-4" aria-hidden /> Configurar verificação em dois passos
        </Button>
      </form>
    );
  }

  const secret = start.data.secret;
  return (
    <div className="grid gap-6 md:grid-cols-[auto_1fr]">
      <div className="space-y-3">
        <div
          className="mx-auto w-48 rounded-2xl bg-white p-3 shadow-sm [&>svg]:h-auto [&>svg]:w-full"
          role="img"
          aria-label="QR Code para configurar a app autenticadora"
          // SVG gerado no servidor pela biblioteca qrcode a partir de um URI otpauth nosso.
          dangerouslySetInnerHTML={{ __html: start.data.qrSvg ?? "" }}
        />
        <div className="text-center">
          <p className="label-caps">Chave manual</p>
          <p className="mt-1 break-all font-mono text-xs tracking-wider text-on-surface">{secret.match(/.{1,4}/g)?.join(" ")}</p>
        </div>
      </div>
      <form action={confirmAction} className="space-y-4" noValidate>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-on-surface-variant">
          <li>Leia o QR Code com a app autenticadora (ou escreva a chave manual).</li>
          <li>Introduza o código de 6 dígitos que a app mostra e a sua password.</li>
        </ol>
        {confirm.message && <Alert tone="danger">{confirm.message}</Alert>}
        <CodeInput error={err.code} />
        <PasswordInput error={err.password} />
        <p className="text-xs text-muted">A configuração expira em 10 minutos.</p>
        <Button type="submit" disabled={confirming}>
          <Spinner on={confirming} /> Ativar
        </Button>
      </form>
    </div>
  );
}

function ConfirmWithCode({
  action,
  submitLabel,
  variant,
  pending,
  state,
}: {
  action: (form: FormData) => void;
  submitLabel: string;
  variant: "secondary" | "danger";
  pending: boolean;
  state: ActionState;
}) {
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3" noValidate>
      {state.message && !state.ok && <Alert tone="danger">{state.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <CodeInput error={err.code} label="Código da app ou de recuperação" />
        <PasswordInput error={err.password} />
      </div>
      <Button type="submit" variant={variant} disabled={pending}>
        <Spinner on={pending} /> {submitLabel}
      </Button>
    </form>
  );
}

export function RegenerateCodes() {
  const router = useRouter();
  const [state, action, pending] = useActionState(regenerateCodesAction, initialActionState);
  const [open, setOpen] = useState(false);
  if (state.ok && state.data?.codes) {
    return <RecoveryCodesPanel codes={state.data.codes.split("\n")} onDone={() => router.refresh()} />;
  }
  if (!open) {
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Gerar novos códigos de recuperação
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-on-surface-variant">Os códigos atuais deixam de funcionar.</p>
      <ConfirmWithCode action={action} submitLabel="Gerar novos códigos" variant="secondary" pending={pending} state={state} />
    </div>
  );
}

export function DisableMfa() {
  const [state, action, pending] = useActionState(disableMfaAction, initialActionState);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button type="button" variant="danger" onClick={() => setOpen(true)}>
        Desativar verificação em dois passos
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-on-surface-variant">A conta fica protegida apenas pela password.</p>
      <ConfirmWithCode action={action} submitLabel="Desativar" variant="danger" pending={pending} state={state} />
    </div>
  );
}

export function RevokeOtherSessions({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState(revokeOtherSessionsAction, initialActionState);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="secondary" disabled={pending || disabled}>
        <Spinner on={pending} /> Terminar as outras sessões
      </Button>
      {state.message && (
        <span role="status" className={state.ok ? "text-sm text-success-ink" : "text-sm text-danger-ink"}>
          {state.message}
        </span>
      )}
    </form>
  );
}
