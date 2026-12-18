"use client";

import { Check, Copy, Link2, Loader2, LogOut, Mail, Pencil, PauseCircle, PlayCircle, Send, Share2, Trash2, UserPlus, X } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import type { MembershipRole } from "@prisma/client";
import { GATE_SCOPED_ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, type OrgRole } from "@/modules/identity/domain/permissions";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button, Field, Input, Select } from "@/shared/ui/primitives";
import {
  inviteMemberAction,
  memberCommandAction,
  resendInvitationAction,
  revokeDeviceAction,
  revokeInvitationAction,
  updateMemberAction,
} from "./actions";

export interface GateOption {
  id: string;
  label: string;
}

const ROLE_ORDER: OrgRole[] = ["GATE_OPERATOR", "GATE_CHIEF", "FINANCE_OFFICER", "PARTNER", "ORGANIZER"];

function GateSelect({ gates, role, defaultValue, id }: { gates: GateOption[]; role: OrgRole; defaultValue?: string; id: string }) {
  const scoped = GATE_SCOPED_ROLES.includes(role);
  return (
    <Select id={id} name="assignedGateId" defaultValue={scoped ? (defaultValue ?? "") : ""} disabled={!scoped}>
      <option value="">{scoped ? "Todas as portarias (supervisão flutuante)" : "Não aplicável a esta função"}</option>
      {gates.map((g) => (
        <option key={g.id} value={g.id}>
          {g.label}
        </option>
      ))}
    </Select>
  );
}

/* ------------------------------------------------------------------ Convite */

export function InviteMember({ gates }: { gates: GateOption[] }) {
  const [state, action, pending] = useActionState(inviteMemberAction, initialActionState);
  const [role, setRole] = useState<OrgRole>("GATE_OPERATOR");
  const [formKey, setFormKey] = useState(0);
  const err = state.fieldErrors ?? {};
  const v = state.ok ? {} : (state.values ?? {});
  const invite = state.ok ? state.data : undefined;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <form key={formKey} action={action} className="glass space-y-5 p-5 sm:p-6" noValidate>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand" aria-hidden>
              <UserPlus className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-semibold">Convidar membro da equipa</h2>
              <p className="text-sm text-on-surface-variant">
                Enviamos à pessoa um email com um link de uso único; também o pode partilhar por QR Code. A pessoa define a sua
                própria password — nunca partilhe a sua.
              </p>
            </div>
          </div>
        </div>
        {state.message && !state.ok && <Alert tone="danger">{state.message}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo" name="name" error={err.name}>
            <Input id="name" name="name" required autoComplete="off" placeholder="Ex.: Miguel Ângelo Santos" defaultValue={v.name} invalid={!!err.name} />
          </Field>
          <Field label="Email" name="email" error={err.email} hint="Será o login da pessoa.">
            <Input id="email" name="email" type="email" required autoComplete="off" placeholder="operador@exemplo.com" defaultValue={v.email} invalid={!!err.email} />
          </Field>
          <Field label="Função" name="role" error={err.role} hint={ROLE_DESCRIPTIONS[role]}>
            <Select id="role" name="role" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {ROLE_ORDER.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Portaria atribuída"
            name="assignedGateId"
            error={err.assignedGateId}
            hint={GATE_SCOPED_ROLES.includes(role) ? "Se definida, só valida bilhetes nesta portaria." : undefined}
          >
            <GateSelect id="assignedGateId" gates={gates} role={role} defaultValue={v.assignedGateId} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-4">
          <Button type="reset" variant="ghost" onClick={() => setRole("GATE_OPERATOR")}>
            Limpar
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            Enviar convite
          </Button>
        </div>
      </form>

      <InviteResult
        invite={invite}
        onDone={() => {
          setFormKey((k) => k + 1);
          setRole("GATE_OPERATOR");
        }}
      />
    </div>
  );
}

function InviteResult({ invite, onDone }: { invite?: Record<string, string>; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const live = invite && dismissed !== invite.url ? invite : undefined;
  // Só é avaliado quando há convite (sempre após uma ação no cliente), nunca no SSR.
  const canShare = !!live && typeof navigator !== "undefined" && "share" in navigator;
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (live) panel.current?.focus();
  }, [live]);

  async function copy() {
    if (!live) return;
    try {
      await navigator.clipboard.writeText(live.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-live="polite"
      aria-labelledby="invite-result-title"
      className="glass flex flex-col p-5 outline-none sm:p-6"
    >
      <p className="label-caps text-brand">Acesso por QR Code</p>
      <h2 id="invite-result-title" className="mt-1 text-lg font-semibold">
        {live ? `Convite para ${live.name}` : "Link de acesso do membro"}
      </h2>
      {!live ? (
        <div className="mt-4 flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-outline-variant bg-surface-lowest/60 px-6 py-10 text-center">
          <Link2 className="mb-3 h-8 w-8 text-brand" aria-hidden />
          <p className="max-w-xs text-sm text-on-surface-variant">
            Depois de gerar o convite, o QR Code aparece aqui. O membro aponta a câmara do telemóvel para entrar no terminal
            sem escrever links longos.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-1 flex-col gap-4">
          <div
            className="mx-auto w-48 rounded-2xl bg-white p-3 shadow-sm [&>svg]:h-auto [&>svg]:w-full"
            role="img"
            aria-label="QR Code do link de convite"
            // SVG gerado no servidor pela biblioteca qrcode a partir de um URL nosso.
            dangerouslySetInnerHTML={{ __html: live.qrSvg }}
          />
          <p className="text-center text-xs text-on-surface-variant">
            Válido até{" "}
            <time dateTime={live.expiresAt} className="font-semibold text-on-surface">
              {new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(new Date(live.expiresAt))}
            </time>{" "}
            · uso único
          </p>
          <label htmlFor="invite-url" className="sr-only">
            Link de convite
          </label>
          <input
            id="invite-url"
            readOnly
            value={live.url}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full truncate rounded-xl border border-divider bg-surface-low px-3 py-2 font-mono text-xs text-on-surface-variant"
          />
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" onClick={copy}>
              {copied ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied ? "Copiado" : "Copiar link"}
            </Button>
            {canShare ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigator.share({ title: "Convite VN TICKETS", url: live.url }).catch(() => undefined)}
              >
                <Share2 className="h-4 w-4" aria-hidden /> Partilhar
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setDismissed(live.url);
                  onDone();
                }}
              >
                Concluído
              </Button>
            )}
          </div>
          {live.simulated ? (
            <Alert tone="brand" title="Email em modo simulado">
              O email para {live.email} fica na caixa de correio da plataforma e não chega à pessoa. Partilhe o link ou o QR
              Code.
            </Alert>
          ) : (
            <Alert tone="success" title="Email a caminho">
              Enviamos o convite para {live.email}. O link e o QR Code servem se a pessoa estiver ao seu lado.
            </Alert>
          )}
          <Alert tone="warning">Este link dá acesso a quem o tiver. Partilhe-o apenas com a pessoa convidada.</Alert>
          {canShare && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setDismissed(live.url);
                onDone();
              }}
            >
              Concluído — convidar outra pessoa
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ Ações por membro */

export interface MemberActionsProps {
  membershipId: string;
  name: string;
  role: MembershipRole;
  assignedGateId: string | null;
  suspended: boolean;
  isSelf: boolean;
  activeSessions: number;
  gates: GateOption[];
}

function CommandButton({
  membershipId,
  command,
  label,
  icon,
  confirmText,
  tone = "default",
  action,
}: {
  membershipId: string;
  command: "suspend" | "reactivate" | "remove" | "disconnect";
  label: string;
  icon: React.ReactNode;
  confirmText?: string;
  tone?: "default" | "danger";
  action: (form: FormData) => void;
}) {
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
    >
      <input type="hidden" name="membershipId" value={membershipId} />
      <input type="hidden" name="command" value={command} />
      <button
        type="submit"
        title={label}
        aria-label={label}
        className={
          tone === "danger"
            ? "flex h-9 w-9 items-center justify-center rounded-lg text-danger-ink hover:bg-danger-bg"
            : "flex h-9 w-9 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-low hover:text-on-surface"
        }
      >
        {icon}
      </button>
    </form>
  );
}

export function MemberActions(props: MemberActionsProps) {
  const [cmdState, cmdAction, cmdPending] = useActionState(memberCommandAction, initialActionState);
  const [editState, editAction, editPending] = useActionState(updateMemberAction, initialActionState);
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<OrgRole>(props.role);
  // Fecha o editor quando a gravação tem sucesso (ajuste de estado durante o render).
  const [seenEditState, setSeenEditState] = useState(editState);
  if (editState !== seenEditState) {
    setSeenEditState(editState);
    if (editState.ok) setEditing(false);
  }

  const feedback = editState.message && (editState.ok || editing) ? editState : cmdState;

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-0.5" aria-busy={cmdPending || editPending}>
        <button
          type="button"
          onClick={() => setEditing((e) => !e)}
          aria-expanded={editing}
          aria-label={`Editar função e portaria de ${props.name}`}
          title="Editar função e portaria"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-low hover:text-on-surface"
        >
          {editing ? <X className="h-4 w-4" aria-hidden /> : <Pencil className="h-4 w-4" aria-hidden />}
        </button>
        {props.activeSessions > 0 && (
          <CommandButton
            membershipId={props.membershipId}
            command="disconnect"
            label={`Terminar sessões de ${props.name}`}
            icon={<LogOut className="h-4 w-4" aria-hidden />}
            confirmText={props.isSelf ? "Terminar as suas outras sessões (exceto esta)?" : `Terminar todas as sessões de ${props.name}?`}
            action={cmdAction}
          />
        )}
        {!props.isSelf &&
          (props.suspended ? (
            <CommandButton
              membershipId={props.membershipId}
              command="reactivate"
              label={`Reativar ${props.name}`}
              icon={<PlayCircle className="h-4 w-4" aria-hidden />}
              action={cmdAction}
            />
          ) : (
            <CommandButton
              membershipId={props.membershipId}
              command="suspend"
              label={`Suspender ${props.name}`}
              icon={<PauseCircle className="h-4 w-4" aria-hidden />}
              confirmText={`Suspender o acesso de ${props.name}? As sessões ativas terminam de imediato.`}
              action={cmdAction}
            />
          ))}
        {!props.isSelf && (
          <CommandButton
            membershipId={props.membershipId}
            command="remove"
            label={`Remover ${props.name}`}
            icon={<Trash2 className="h-4 w-4" aria-hidden />}
            confirmText={`Remover ${props.name} da organização? O histórico de leituras mantém-se.`}
            tone="danger"
            action={cmdAction}
          />
        )}
      </div>

      {editing && (
        <form action={editAction} className="w-full min-w-64 space-y-2 rounded-xl border border-divider bg-surface-lowest p-3 text-left shadow-sm">
          <input type="hidden" name="membershipId" value={props.membershipId} />
          <label className="block text-xs font-medium" htmlFor={`role-${props.membershipId}`}>
            Função
          </label>
          <Select
            id={`role-${props.membershipId}`}
            name="role"
            value={role}
            disabled={props.isSelf}
            onChange={(e) => setRole(e.target.value as OrgRole)}
          >
            {ROLE_ORDER.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
          {props.isSelf && <input type="hidden" name="role" value={props.role} />}
          <label className="block text-xs font-medium" htmlFor={`gate-${props.membershipId}`}>
            Portaria
          </label>
          <GateSelect id={`gate-${props.membershipId}`} gates={props.gates} role={role} defaultValue={props.assignedGateId ?? ""} />
          <Button type="submit" className="w-full" disabled={editPending}>
            {editPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Guardar
          </Button>
        </form>
      )}

      {feedback.message && (
        <p role={feedback.ok ? "status" : "alert"} className={feedback.ok ? "text-xs text-success-ink" : "text-xs text-danger-ink"}>
          {feedback.message}
        </p>
      )}
    </div>
  );
}

export function RevokeInvitationButton({ invitationId, name }: { invitationId: string; name: string }) {
  const [state, action, pending] = useActionState(revokeInvitationAction, initialActionState);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Revogar o convite de ${name}? O link deixa de funcionar.`)) e.preventDefault();
      }}
      className="flex items-center gap-2"
    >
      <input type="hidden" name="invitationId" value={invitationId} />
      {state.message && !state.ok && <span className="text-xs text-danger-ink">{state.message}</span>}
      <Button type="submit" variant="danger" className="px-3 py-1.5 text-xs" disabled={pending}>
        Revogar
      </Button>
    </form>
  );
}

export function ResendInvitationButton({ invitationId }: { invitationId: string }) {
  const [state, action, pending] = useActionState(resendInvitationAction, initialActionState);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="invitationId" value={invitationId} />
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className={state.ok ? "text-xs text-success-ink" : "text-xs text-danger-ink"}>
          {state.message}
        </span>
      )}
      <Button type="submit" variant="secondary" className="px-3 py-1.5 text-xs" disabled={pending}>
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Mail className="h-3.5 w-3.5" aria-hidden />}
        Reenviar email
      </Button>
    </form>
  );
}

export function RevokeDeviceButton({ deviceId, name }: { deviceId: string; name: string }) {
  const [state, action, pending] = useActionState(revokeDeviceAction, initialActionState);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (
          !window.confirm(
            `Revogar o terminal "${name}"? Deixa de descarregar a lista e de sincronizar; leituras ainda não enviadas por esse terminal perdem-se.`,
          )
        )
          e.preventDefault();
      }}
      className="flex items-center justify-end gap-2"
    >
      <input type="hidden" name="deviceId" value={deviceId} />
      {state.message && !state.ok && <span className="text-xs text-danger-ink">{state.message}</span>}
      <Button type="submit" variant="danger" className="px-3 py-1.5 text-xs" disabled={pending}>
        Revogar
      </Button>
    </form>
  );
}
