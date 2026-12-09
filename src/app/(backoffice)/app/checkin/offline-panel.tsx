"use client";

import { clsx } from "clsx";
import { CloudOff, Loader2, MonitorSmartphone, RefreshCw, ShieldOff, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { Button, Field, Input } from "@/shared/ui/primitives";
import { handOverToSharedTerminalAction } from "./actions";
import type { useOfflineTerminal } from "./use-offline-terminal";

type Offline = ReturnType<typeof useOfflineTerminal>;

function timeLabel(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Painel do modo offline: preparar, estado da lista, sincronização e terminar (ADR-0009). */
export function OfflinePanel({
  offline,
  eventId,
  gateId,
  gateName,
  hasGates,
}: {
  offline: Offline;
  eventId: string;
  gateId: string;
  gateName: string | null;
  hasGates: boolean;
}) {
  const [name, setName] = useState("");
  const [handOverError, setHandOverError] = useState<string | null>(null);
  const [leaving, startLeaving] = useTransition();
  const { status, device, stats, busy, error } = offline;
  const defaultName = `Terminal ${gateName ?? "portaria"}`.slice(0, 60);

  if (status === "loading") return null;

  return (
    <section className="glass space-y-4 p-5" aria-labelledby="offline-title">
      <div className="flex items-start justify-between gap-3">
        <h2 id="offline-title" className="flex items-center gap-2 font-display text-lg font-semibold">
          <CloudOff className="h-5 w-5 text-brand" aria-hidden /> Modo offline
        </h2>
        <span
          className={clsx(
            "rounded-full px-2.5 py-1 text-xs font-semibold",
            status === "ready" && "bg-success-bg text-success-ink",
            (status === "rejected" || status === "foreign") && "bg-danger-bg text-danger-ink",
            (status === "shared" || status === "personal") && "bg-warning-bg text-warning-ink",
            (status === "none" || status === "unsupported") && "bg-surface-container text-on-surface-variant",
          )}
        >
          {status === "ready" && "Pronto"}
          {status === "none" && "Não preparado"}
          {status === "unsupported" && "Indisponível"}
          {status === "rejected" && "Recusado"}
          {status === "foreign" && "Outro operador"}
          {status === "shared" && "Terminal partilhado"}
          {status === "personal" && "Uso pessoal"}
        </span>
      </div>

      {status === "unsupported" && (
        <p className="text-sm text-on-surface-variant">Este browser não suporta armazenamento local seguro (IndexedDB/WebCrypto).</p>
      )}

      {status === "none" && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void offline.prepare({ eventId, gateId: gateId || null, name: name.trim() || defaultName });
          }}
        >
          <p className="text-sm text-on-surface-variant">
            Descarrega a lista de bilhetes deste evento para validar sem rede. As entradas offline são
            <strong> provisórias</strong> e confirmadas pelo servidor quando a ligação voltar.
          </p>
          <Field label="Nome do terminal" name="device-name" hint="Ex.: Telemóvel portaria norte">
            <Input id="device-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={defaultName} maxLength={60} />
          </Field>
          <Button type="submit" variant="accent" disabled={busy !== null || (hasGates && !gateId)}>
            {busy === "prepare" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CloudOff className="h-4 w-4" aria-hidden />}
            Preparar este terminal
          </Button>
        </form>
      )}

      {device && status !== "none" && (
        <>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="label-caps">Evento</dt>
              <dd className="font-semibold">{device.eventTitle}</dd>
            </div>
            <div>
              <dt className="label-caps">Portaria</dt>
              <dd className="font-semibold">{device.gateName ?? "Sem portaria"}</dd>
            </div>
            <div>
              <dt className="label-caps">Bilhetes na lista</dt>
              <dd className="tabular font-semibold">{stats.tickets}</dd>
            </div>
            <div>
              <dt className="label-caps">Por sincronizar</dt>
              <dd className={clsx("tabular font-semibold", stats.pending > 0 && "text-warning-ink")}>{stats.pending}</dd>
            </div>
            <div>
              <dt className="label-caps">Lista atualizada</dt>
              <dd className="tabular">{timeLabel(device.lastRefreshAt)}</dd>
            </div>
            <div>
              <dt className="label-caps">Válido até</dt>
              <dd className="tabular">{new Date(device.expiresAt).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })}</dd>
            </div>
          </dl>

          {stats.conflicts > 0 && (
            <p className="flex items-start gap-2 rounded-xl bg-danger-bg px-3 py-2 text-sm text-danger-ink" role="status">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {stats.conflicts} entrada(s) aceite(s) offline foram recusadas pelo servidor (bilhete já usado noutra portaria ou reembolsado).
            </p>
          )}
          {status === "foreign" && (
            <p className="rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning-ink">
              Este terminal foi preparado por {device.operatorName}. A validação offline fica desativada para si; sincronize e termine o modo offline.
            </p>
          )}
          {status === "shared" && (
            <p className="rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning-ink">
              Este terminal foi entregue como terminal partilhado. Os operadores entram com o PIN de turno em{" "}
              <a href="/portaria" className="font-semibold underline">
                /portaria
              </a>
              .
            </p>
          )}
          {status === "rejected" && (
            <p className="flex items-start gap-2 rounded-xl bg-danger-bg px-3 py-2 text-sm text-danger-ink">
              <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              O servidor deixou de aceitar este terminal (revogado, expirado ou operador sem acesso). A validação offline está desativada.
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            {offline.mode === "session" && status === "ready" && (
              <Button
                type="button"
                variant="accent"
                disabled={busy !== null || leaving}
                onClick={() => {
                  if (
                    !window.confirm(
                      "Usar como terminal partilhado? A sua sessão termina neste dispositivo e cada operador entra com o seu PIN de turno.",
                    )
                  ) {
                    return;
                  }
                  setHandOverError(null);
                  void offline.handOver().then((message) => {
                    if (message) setHandOverError(message);
                    else startLeaving(() => handOverToSharedTerminalAction());
                  });
                }}
              >
                {busy === "shift" || leaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <MonitorSmartphone className="h-4 w-4" aria-hidden />
                )}
                Usar como terminal partilhado
              </Button>
            )}
            {status !== "rejected" && (
              <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => void offline.syncNow({ manual: true })}>
                {busy === "sync" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
                Sincronizar agora
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => {
                const force =
                  stats.pending > 0 &&
                  (status === "rejected" || !navigator.onLine) &&
                  window.confirm(
                    `Há ${stats.pending} leitura(s) por sincronizar que serão PERDIDAS. Terminar mesmo assim e apagar os dados deste terminal?`,
                  );
                void offline.end({ force });
              }}
            >
              {busy === "end" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ShieldOff className="h-4 w-4" aria-hidden />}
              Terminar modo offline
            </Button>
          </div>
        </>
      )}

      {handOverError && (
        <p className="rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning-ink" role="alert">
          {handOverError}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning-ink" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
