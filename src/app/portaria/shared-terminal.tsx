"use client";

import { clsx } from "clsx";
import { ArrowLeft, KeyRound, Loader2, Lock, LogOut, RefreshCw, ShieldOff, UserRound, Users, WifiOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeShiftPin, SHIFT_PIN_LENGTH } from "@/modules/checkin/domain/shift-pin";
import { type ShiftOperator, useOfflineTerminal } from "@/app/(backoffice)/app/checkin/use-offline-terminal";
import { type OfflineTerminal, TerminalView } from "@/app/(backoffice)/app/checkin/terminal";
import { Alert, BrandMark, Button, ButtonLink, Input } from "@/shared/ui/primitives";

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

export function SharedTerminal() {
  const offline = useOfflineTerminal({ kind: "shared" });
  const online = useOnline();
  const [switching, setSwitching] = useState(false);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const { status, device } = offline;
  const shift = device?.shift ?? null;

  const events = useMemo(
    () =>
      device
        ? [{ id: device.eventId, title: device.eventTitle, gates: device.gateId ? [{ id: device.gateId, name: device.gateName ?? "Portaria" }] : [] }]
        : [],
    [device],
  );

  const locked = status === "ready" && (!shift || switching);

  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-navy/95 text-white backdrop-blur-xl">
        <div className="mx-auto flex min-h-16 max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3">
            <BrandMark inverted />
            {device && status === "ready" && (
              <span className="hidden text-sm text-slate-300 md:inline">
                {device.eventTitle} · {device.gateName ?? "Sem portaria"}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className={clsx("flex items-center gap-1.5 text-xs font-semibold", online ? "text-success" : "text-warning")}>
              {online ? "Online" : (<><WifiOff className="h-3.5 w-3.5" aria-hidden /> Sem rede</>)}
            </span>
            {status === "ready" && shift && !switching && (
              <>
                <span className="flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5" data-testid="shift-operator">
                  <UserRound className="h-4 w-4" aria-hidden />
                  <span>
                    <span className="text-slate-300">Operador de turno: </span>
                    <strong>{shift.name}</strong>
                  </span>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  className="px-3 py-1.5 text-xs"
                  onClick={() => {
                    setShiftError(null);
                    setSwitching(true);
                  }}
                >
                  <Users className="h-3.5 w-3.5" aria-hidden /> Trocar operador
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="px-3 py-1.5 text-xs"
                  disabled={offline.busy !== null}
                  onClick={() => {
                    setShiftError(null);
                    void offline.endShift().then(setShiftError);
                  }}
                >
                  {offline.busy === "shift" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Lock className="h-3.5 w-3.5" aria-hidden />}
                  Terminar turno
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="conteudo" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        {shiftError && !locked && (
          <div className="mb-4">
            <Alert tone="warning">{shiftError}</Alert>
          </div>
        )}
        {status === "loading" && (
          <p className="flex items-center gap-2 text-on-surface-variant">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> A abrir o terminal…
          </p>
        )}
        {status === "unsupported" && (
          <Notice title="Browser não suportado">
            Este browser não permite guardar o terminal em segurança (IndexedDB/WebCrypto). Use um browser recente.
          </Notice>
        )}
        {(status === "none" || status === "personal") && (
          <Notice title="Este dispositivo não é um terminal partilhado">
            <p>
              {status === "personal" && device
                ? `Está preparado para uso pessoal de ${device.operatorName}. `
                : "Ainda não foi preparado. "}
              Um chefe de portaria inicia sessão, prepara o modo offline em Validação &amp; Check-in e escolhe
              <strong> Usar como terminal partilhado</strong>.
            </p>
            <div className="mt-4">
              <ButtonLink href={status === "personal" ? "/app/checkin" : "/entrar"} variant="accent">
                {status === "personal" ? "Abrir Validação & Check-in" : "Iniciar sessão"}
              </ButtonLink>
            </div>
          </Notice>
        )}
        {status === "rejected" && <RejectedNotice offline={offline} />}
        {locked && device && (
          <LockScreen
            offline={offline}
            online={online}
            title={device.name}
            subtitle={`${device.eventTitle} · ${device.gateName ?? "Sem portaria"}`}
            current={shift}
            onCancel={shift ? () => setSwitching(false) : undefined}
            onOpened={() => setSwitching(false)}
          />
        )}
        {status === "ready" && shift && !switching && device && (
          <TerminalView key={shift.userId} events={events} initialEventId={device.eventId} offline={offline} />
        )}
      </main>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="glass mx-auto max-w-xl space-y-2 p-6">
      <h1 className="font-display text-xl font-bold">{title}</h1>
      <div className="text-sm text-on-surface-variant">{children}</div>
    </section>
  );
}

function RejectedNotice({ offline }: { offline: OfflineTerminal }) {
  return (
    <Notice title="Terminal desativado">
      <p className="flex items-start gap-2">
        <ShieldOff className="mt-0.5 h-4 w-4 shrink-0 text-danger-ink" aria-hidden />O servidor deixou de aceitar este terminal (revogado,
        expirado ou responsável sem acesso).
      </p>
      <div className="mt-4">
        <Button
          type="button"
          variant="secondary"
          disabled={offline.busy !== null}
          onClick={() => {
            const pending = offline.stats.pending;
            const force =
              pending === 0 ||
              window.confirm(`Há ${pending} leitura(s) por sincronizar que serão PERDIDAS. Apagar os dados deste terminal?`);
            if (force) void offline.end({ force: true });
          }}
        >
          <LogOut className="h-4 w-4" aria-hidden /> Apagar dados deste terminal
        </Button>
      </div>
    </Notice>
  );
}

function LockScreen({
  offline,
  online,
  title,
  subtitle,
  current,
  onCancel,
  onOpened,
}: {
  offline: OfflineTerminal;
  online: boolean;
  title: string;
  subtitle: string;
  current: { userId: string; name: string } | null;
  onCancel?: () => void;
  onOpened: () => void;
}) {
  const [selected, setSelected] = useState<ShiftOperator | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const pinRef = useRef<HTMLInputElement>(null);
  const { refreshShift, startShift, operators, busy, shiftReachable } = offline;
  const unreachable = !online || shiftReachable === false;

  useEffect(() => {
    void refreshShift().finally(() => setLoading(false));
  }, [refreshShift]);

  useEffect(() => {
    if (selected) pinRef.current?.focus();
  }, [selected]);

  const submit = async () => {
    if (!selected) return;
    const normalized = normalizeShiftPin(pin);
    if (!normalized) {
      setError(`O PIN tem ${SHIFT_PIN_LENGTH} dígitos.`);
      return;
    }
    setError(null);
    const message = await startShift(selected.userId, normalized);
    setPin("");
    if (message) {
      setError(message);
      return;
    }
    onOpened();
  };

  return (
    <section className="glass mx-auto max-w-2xl space-y-5 p-6" aria-labelledby="lock-title">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="label-caps flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden /> {current ? "Trocar operador" : "Terminal bloqueado"}
          </p>
          <h1 id="lock-title" className="font-display text-2xl font-bold">
            {title}
          </h1>
          <p className="text-sm text-on-surface-variant">{subtitle}</p>
        </div>
        <Button type="button" variant="secondary" className="px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => void refreshShift()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Atualizar
        </Button>
      </div>

      {unreachable && !loading && (
        <Alert tone="warning">
          Sem ligação ao servidor: a troca de operador exige rede.
          {current ? ` O turno de ${current.name} mantém-se.` : ""}
        </Alert>
      )}

      {!selected ? (
        <div>
          <h2 className="mb-3 font-semibold">Quem vai validar?</h2>
          {loading && operators.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-on-surface-variant">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> A carregar operadores…
            </p>
          ) : operators.length === 0 ? (
            !unreachable && (
              <p className="text-sm text-on-surface-variant">
                Nenhum operador tem PIN de turno válido para este evento. O chefe de portaria gera-os em PINs de turno.
              </p>
            )
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {operators.map((op) => (
                <li key={op.userId}>
                  <button
                    type="button"
                    disabled={op.locked || unreachable}
                    onClick={() => {
                      setError(null);
                      setPin("");
                      setSelected(op);
                    }}
                    className="flex w-full items-center gap-3 rounded-2xl border border-divider bg-surface-lowest p-3 text-left transition hover:border-brand disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-navy font-semibold text-white" aria-hidden>
                      {initials(op.name)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{op.name}</span>
                      <span className="block text-xs text-muted">
                        {op.locked ? "PIN bloqueado — peça um novo" : op.roleLabel}
                        {current?.userId === op.userId ? " · em turno" : ""}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-navy text-lg font-semibold text-white" aria-hidden>
              {initials(selected.name)}
            </span>
            <div>
              <p className="font-semibold">{selected.name}</p>
              <p className="text-xs text-muted">{selected.roleLabel}</p>
            </div>
          </div>
          <div>
            <label htmlFor="shift-pin" className="mb-1 block text-sm font-medium">
              PIN de turno
            </label>
            <Input
              ref={pinRef}
              id="shift-pin"
              name="pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              placeholder="••••••"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/[^\d-]/g, ""))}
              className="max-w-48 text-center font-mono text-2xl tracking-[0.4em]"
              invalid={!!error}
              aria-describedby={error ? "shift-pin-error" : undefined}
            />
            {error && (
              <p id="shift-pin-error" className="mt-2 text-sm text-danger-ink" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="accent" disabled={busy !== null || unreachable || normalizeShiftPin(pin) === null}>
              {busy === "shift" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
              Abrir turno
            </Button>
            <Button type="button" variant="secondary" onClick={() => setSelected(null)}>
              <ArrowLeft className="h-4 w-4" aria-hidden /> Outro operador
            </Button>
          </div>
        </form>
      )}

      {onCancel && (
        <div className="border-t border-divider pt-4">
          <Button type="button" variant="secondary" onClick={onCancel}>
            Voltar ao turno de {current?.name}
          </Button>
        </div>
      )}
    </section>
  );
}
