"use client";

import { clsx } from "clsx";
import { Camera, CameraOff, CheckCircle2, History, Keyboard, Loader2, ShieldAlert, WifiOff, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { OFFLINE_MESSAGES, parseScanInput } from "@/modules/checkin/domain/offline";
import { Button, Field, Input, Select } from "@/shared/ui/primitives";
import { OfflinePanel } from "./offline-panel";
import { useOfflineTerminal } from "./use-offline-terminal";

export type OfflineTerminal = ReturnType<typeof useOfflineTerminal>;

export interface EventOption {
  id: string;
  title: string;
  gates: { id: string; name: string }[];
}

type Result =
  | "ACCEPTED"
  | "DUPLICATE"
  | "INVALID"
  | "REFUNDED"
  | "CANCELLED"
  | "WRONG_EVENT"
  | "GATE_NOT_AUTHORIZED";

interface ScanResponse {
  result: Result;
  message: string;
  ticket?: { publicCode: string | null; holderName: string; batchName: string };
  previousCheckin?: { at: string; gateName: string | null };
  latencyMs: number;
}

interface HistoryEntry extends ScanResponse {
  at: Date;
  roundTripMs: number;
  /** Decisão provisória tomada no terminal sem servidor (ADR-0009). */
  offline?: { reason: string };
}

/** Sem resposta do servidor neste prazo, um terminal preparado decide localmente. */
const ONLINE_TIMEOUT_MS = 4000;

type Feedback =
  | { kind: "result"; data: HistoryEntry }
  | { kind: "error"; message: string }
  | null;

// API BarcodeDetector (Chromium/Android). Não existe nos tipos DOM do TypeScript.
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike;

function beep(ok: boolean) {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.35));
    osc.onended = () => void ctx.close();
  } catch {
    /* áudio indisponível: feedback visual mantém-se */
  }
  if ("vibrate" in navigator) navigator.vibrate(ok ? 60 : [120, 60, 120]);
}

/** Terminal com a sessão pessoal do operador (/app/checkin). */
export function CheckinTerminal({ events, initialEventId, userId }: { events: EventOption[]; initialEventId: string; userId: string }) {
  const offline = useOfflineTerminal({ kind: "session", userId });
  return <TerminalView events={events} initialEventId={initialEventId} offline={offline} />;
}

/** Leitura (câmara/manual), resultado e histórico. Partilhado por /app/checkin e /portaria. */
export function TerminalView({
  events,
  initialEventId,
  offline,
}: {
  events: EventOption[];
  initialEventId: string;
  offline: OfflineTerminal;
}) {
  const [selectedEventId, setEventId] = useState(initialEventId);
  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? events[0];
  const [selectedGateId, setGateId] = useState<string>(selectedEvent.gates[0]?.id ?? "");
  // Com o modo offline preparado, o terminal fica preso ao evento/portaria do dispositivo.
  const locked = offline.status === "ready" ? offline.device : null;
  const eventId = locked?.eventId ?? selectedEventId;
  const gateId = locked ? (locked.gateId ?? "") : selectedGateId;
  const event = events.find((e) => e.id === eventId) ?? selectedEvent;
  const [manual, setManual] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [online, setOnline] = useState(true);
  const [camera, setCamera] = useState<"off" | "on" | "unsupported" | "denied">("off");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScan = useRef<{ value: string; at: number }>({ value: "", at: 0 });
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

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

  const { validateLocal, validateOnline, noteOnlineCheckin } = offline;
  const offlineReady = offline.status === "ready";

  const show = useCallback((entry: HistoryEntry) => {
    setFeedback({ kind: "result", data: entry });
    setHistory((h) => [entry, ...h].slice(0, 12));
    beep(entry.result === "ACCEPTED");
  }, []);

  /** Decisão local provisória (mesmo scanId do pedido online, para a sincronização reconhecer reenvios). */
  const decideLocally = useCallback(
    async (value: string, scanId: string, started: number, reason: string): Promise<boolean> => {
      const decision = await validateLocal(value, scanId);
      if (!decision) return false;
      const parsed = parseScanInput(value);
      show({
        result: decision.result,
        message: OFFLINE_MESSAGES[decision.result],
        ticket: decision.ticket
          ? { publicCode: parsed.kind === "code" ? parsed.value : null, holderName: decision.ticket.n, batchName: decision.ticket.b }
          : undefined,
        latencyMs: 0,
        at: new Date(),
        roundTripMs: Math.round(performance.now() - started),
        offline: { reason },
      });
      return true;
    },
    [show, validateLocal],
  );

  const validate = useCallback(
    async (input: string) => {
      const value = input.trim();
      if (!value || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      const started = performance.now();
      const scanId = crypto.randomUUID();
      const controller = new AbortController();
      const timer = offlineReady ? window.setTimeout(() => controller.abort(), ONLINE_TIMEOUT_MS) : undefined;
      try {
        if (offlineReady && !navigator.onLine) {
          await decideLocally(value, scanId, started, "sem rede");
          return;
        }
        const res = await validateOnline({ value, scanId, eventId, gateId, signal: controller.signal });
        const json = (await res.json()) as ScanResponse | { error: { message: string } };
        if (!res.ok || "error" in json) {
          const message = "error" in json ? json.error.message : "Falha na validação.";
          setFeedback({ kind: "error", message });
          beep(false);
          return;
        }
        show({ ...json, at: new Date(), roundTripMs: Math.round(performance.now() - started) });
        if (offlineReady && json.ticket?.publicCode && (json.result === "ACCEPTED" || json.result === "DUPLICATE")) {
          void noteOnlineCheckin(json.ticket.publicCode);
        }
      } catch {
        // Sem resposta do servidor: só um terminal preparado decide (provisoriamente). Caso contrário, NÃO valida.
        const reason = controller.signal.aborted ? "servidor sem resposta" : "sem ligação";
        if (offlineReady && (await decideLocally(value, scanId, started, reason))) return;
        setFeedback({ kind: "error", message: "Sem ligação ao servidor. A entrada NÃO foi validada — tente novamente." });
        beep(false);
      } finally {
        window.clearTimeout(timer);
        busyRef.current = false;
        setBusy(false);
        setManual("");
        inputRef.current?.focus();
      }
    },
    [eventId, gateId, offlineReady, decideLocally, noteOnlineCheckin, show, validateOnline],
  );

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamera((c) => (c === "on" ? "off" : c));
  }, []);

  const startCamera = useCallback(async () => {
    const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setCamera("unsupported");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      streamRef.current = stream;
      setCamera("on");
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      const detector = new Detector({ formats: ["qr_code"] });
      const loop = async () => {
        if (!streamRef.current) return;
        try {
          const codes = await detector.detect(video);
          const value = codes[0]?.rawValue;
          const now = Date.now();
          // Evita ler o mesmo código repetidamente enquanto está à frente da câmara.
          if (value && !(value === lastScan.current.value && now - lastScan.current.at < 3000)) {
            lastScan.current = { value, at: now };
            await validate(value);
          }
        } catch {
          /* frame inválido: ignorar */
        }
        window.setTimeout(loop, 200);
      };
      void loop();
    } catch {
      setCamera("denied");
    }
  }, [validate]);

  useEffect(() => stopCamera, [stopCamera]);

  const result = feedback?.kind === "result" ? feedback.data : null;
  const accepted = result?.result === "ACCEPTED";

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="space-y-6">
        {locked ? (
          <div className="glass grid gap-4 p-5 sm:grid-cols-2">
            <div>
              <p className="label-caps">Evento (modo offline)</p>
              <p className="font-semibold">{locked.eventTitle}</p>
            </div>
            <div>
              <p className="label-caps">Portaria</p>
              <p className="font-semibold">{locked.gateName ?? "Sem portaria"}</p>
            </div>
          </div>
        ) : (
          <div className="glass grid gap-4 p-5 sm:grid-cols-2">
            <Field label="Evento" name="event">
              <Select
                id="event"
                value={eventId}
                onChange={(e) => {
                  const next = events.find((ev) => ev.id === e.target.value);
                  setEventId(e.target.value);
                  setGateId(next?.gates[0]?.id ?? "");
                  setFeedback(null);
                }}
              >
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Portaria" name="gate" hint={event.gates.length === 0 ? "Sem portarias criadas — entradas ficam sem portaria." : undefined}>
              <Select id="gate" value={gateId} onChange={(e) => setGateId(e.target.value)}>
                {event.gates.length === 0 && <option value="">Sem portaria</option>}
                {event.gates.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}

        <div className="glass-dark relative overflow-hidden p-5">
          <div className="mb-3 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-300">
            <span className="flex items-center gap-2">
              <span className={clsx("h-2 w-2 rounded-full", camera === "on" ? "animate-pulse bg-success" : "bg-slate-500")} />
              Sensor ótico
            </span>
            <span className={clsx("flex items-center gap-1.5", online ? "text-success" : "text-warning")}>
              {online ? "Online" : (<><WifiOff className="h-3.5 w-3.5" aria-hidden /> Sem rede</>)}
              {offlineReady && <span className="text-slate-300">· offline pronto</span>}
            </span>
          </div>
          <div className="relative aspect-video overflow-hidden rounded-2xl bg-black/60">
            <video ref={videoRef} className={clsx("h-full w-full object-cover", camera !== "on" && "hidden")} muted playsInline aria-label="Pré-visualização da câmara" />
            {camera !== "on" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-slate-300">
                <CameraOff className="h-8 w-8" aria-hidden />
                {camera === "unsupported" && <p>Leitura por câmara não suportada neste browser. Use um leitor USB/Bluetooth ou a entrada manual.</p>}
                {camera === "denied" && <p>Acesso à câmara recusado. Autorize a câmara nas definições do browser.</p>}
                {camera === "off" && <p>Câmara desligada.</p>}
              </div>
            )}
            {camera === "on" && (
              <div className="pointer-events-none absolute inset-8 rounded-2xl border-2 border-cyan/70" aria-hidden />
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {camera === "on" ? (
              <Button type="button" variant="secondary" onClick={stopCamera}>
                <CameraOff className="h-4 w-4" aria-hidden /> Desligar câmara
              </Button>
            ) : (
              <Button type="button" variant="accent" onClick={startCamera}>
                <Camera className="h-4 w-4" aria-hidden /> Ligar câmara
              </Button>
            )}
          </div>
        </div>

        <form
          className="glass space-y-3 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void validate(manual);
          }}
        >
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            <Keyboard className="h-5 w-5 text-brand" aria-hidden /> Entrada manual / leitor
          </h2>
          <p className="text-sm text-on-surface-variant">
            Introduza o código do bilhete (ex.: TK-XXXX-XXXX) ou use um leitor de QR que escreve no campo e envia Enter.
          </p>
          <div className="flex gap-2">
            <label htmlFor="manual" className="sr-only">Código do bilhete ou conteúdo do QR</label>
            <Input
              ref={inputRef}
              id="manual"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="TK-XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              autoFocus
              className="font-mono"
            />
            <Button type="submit" disabled={busy || !manual.trim()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />} Validar
            </Button>
          </div>
        </form>

        <OfflinePanel
          offline={offline}
          eventId={eventId}
          gateId={gateId}
          gateName={event.gates.find((g) => g.id === gateId)?.name ?? null}
          hasGates={event.gates.length > 0}
        />
      </div>

      <div className="space-y-6">
        <section
          aria-live="assertive"
          aria-atomic="true"
          className={clsx(
            "glass min-h-56 overflow-hidden p-0",
            result && (accepted ? "ring-4 ring-success/60" : "ring-4 ring-danger/60"),
            feedback?.kind === "error" && "ring-4 ring-warning/60",
          )}
        >
          {!feedback && (
            <div className="flex h-56 flex-col items-center justify-center gap-2 text-center text-on-surface-variant">
              <ShieldAlert className="h-8 w-8 text-brand" aria-hidden />
              <p className="font-semibold text-on-surface">Pronto para validar</p>
              <p className="text-sm">Aponte a câmara ao QR Code ou introduza o código.</p>
            </div>
          )}
          {feedback?.kind === "error" && (
            <div className="flex h-56 flex-col items-center justify-center gap-2 bg-warning-bg p-6 text-center text-warning-ink">
              <WifiOff className="h-8 w-8" aria-hidden />
              <p className="font-display text-xl font-bold">Não validado</p>
              <p className="text-sm">{feedback.message}</p>
            </div>
          )}
          {result && (
            <>
              <div className={clsx("flex items-center gap-4 px-6 py-5", accepted ? "bg-success-bg text-success-ink" : "bg-danger-bg text-danger-ink")}>
                {accepted ? <CheckCircle2 className="h-10 w-10 shrink-0" aria-hidden /> : <XCircle className="h-10 w-10 shrink-0" aria-hidden />}
                <div>
                  <p className="font-display text-2xl font-bold">{accepted ? "ACESSO AUTORIZADO" : "ACESSO RECUSADO"}</p>
                  <p className="text-sm font-medium">{result.message}</p>
                  {result.offline && (
                    <p className="mt-1 inline-block rounded-full bg-warning-bg px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-warning-ink">
                      Offline — provisório
                    </p>
                  )}
                </div>
              </div>
              <div className="grid gap-4 p-6 sm:grid-cols-2">
                {result.ticket ? (
                  <>
                    <div>
                      <p className="label-caps">Participante</p>
                      <p className="text-lg font-semibold">{result.ticket.holderName}</p>
                    </div>
                    <div>
                      <p className="label-caps">Lote / tipo</p>
                      <p className="font-semibold">{result.ticket.batchName}</p>
                      {result.ticket.publicCode && <p className="font-mono text-xs text-muted">{result.ticket.publicCode}</p>}
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-on-surface-variant sm:col-span-2">Bilhete não identificado.</p>
                )}
                {result.previousCheckin && (
                  <p className="rounded-xl bg-danger-bg px-3 py-2 text-sm text-danger-ink sm:col-span-2">
                    Primeira entrada às {new Date(result.previousCheckin.at).toLocaleTimeString("pt-PT")}
                    {result.previousCheckin.gateName ? ` · ${result.previousCheckin.gateName}` : ""}
                  </p>
                )}
                <p className="tabular text-xs text-muted sm:col-span-2">
                  {result.offline
                    ? `Decisão local (${result.offline.reason}) · ${result.roundTripMs} ms · será confirmada na sincronização`
                    : `Servidor ${result.latencyMs} ms · ida-e-volta ${result.roundTripMs} ms`}
                </p>
              </div>
            </>
          )}
        </section>

        <section className="glass p-5">
          <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold">
            <History className="h-5 w-5 text-brand" aria-hidden /> Histórico deste terminal
          </h2>
          {history.length === 0 ? (
            <p className="text-sm text-on-surface-variant">Ainda sem leituras nesta sessão.</p>
          ) : (
            <ul className="divide-y divide-divider">
              {history.map((h, i) => (
                <li key={`${h.at.getTime()}-${i}`} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="tabular font-mono text-xs text-muted">{h.at.toLocaleTimeString("pt-PT")}</span>
                  <span className="min-w-0 flex-1 truncate">{h.ticket?.holderName ?? "Não identificado"}</span>
                  {h.offline && <span className="rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning-ink">Offline</span>}
                  <span
                    className={clsx(
                      "rounded-full px-2 py-0.5 text-xs font-semibold",
                      h.result === "ACCEPTED" ? "bg-success-bg text-success-ink" : "bg-danger-bg text-danger-ink",
                    )}
                  >
                    {h.result === "ACCEPTED" ? "Autorizado" : "Recusado"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
