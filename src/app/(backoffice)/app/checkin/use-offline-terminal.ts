"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { OFFLINE_SYNC_BATCH, type OfflineTicket, parseScanInput } from "@/modules/checkin/domain/offline";
import {
  clearOfflineData,
  decideAndRecord,
  type DeviceMeta,
  findTicketByCodeHash,
  getDevice,
  isOfflineSupported,
  type LocalDecision,
  type LocalStats,
  localStats,
  markScansSynced,
  pendingScans,
  putTickets,
  saveDevice,
  setTicketStatus,
  sha256Hex,
  shiftOf,
} from "./offline-store";

/**
 * Estado e operações do modo offline do terminal (ADR-0009):
 * preparar (emparelhar + descarregar lista), atualizar, sincronizar, validar localmente e terminar.
 *
 * Dois modos (ADR-0013):
 *  - "session": /app/checkin, com a sessão pessoal do operador;
 *  - "shared": /portaria, terminal partilhado sem sessão — quem valida é o operador de turno,
 *    que entra com o seu PIN. Trocar de operador exige rede; sem rede, o turno continua.
 */

export type OfflineStatus =
  | "loading"
  | "unsupported"
  | "none"
  | "ready"
  | "foreign"
  | "rejected"
  /** session: o terminal foi entregue como terminal partilhado (/portaria). */
  | "shared"
  /** shared: o terminal está em uso pessoal; ainda não foi entregue como partilhado. */
  | "personal";

export type TerminalMode = { kind: "session"; userId: string } | { kind: "shared" };

export interface ShiftOperator {
  userId: string;
  name: string;
  roleLabel: string;
  locked: boolean;
}

const BACKGROUND_INTERVAL_MS = 30_000;
export const SESSION_SW_SCOPE = "/app/checkin";
export const SHARED_SW_SCOPE = "/portaria";

class DeviceRejected extends Error {}

/** Erro de API com a mensagem do servidor e os detalhes (ex.: turno obrigatório). */
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: Record<string, string>,
  ) {
    super(message);
  }
}

async function apiError(response: Response, fallback: string): Promise<ApiError> {
  try {
    const json = (await response.json()) as { error?: { message?: string; details?: Record<string, string> } };
    return new ApiError(json.error?.message ?? fallback, response.status, json.error?.details);
  } catch {
    return new ApiError(fallback, response.status);
  }
}

async function deviceFetch(meta: DeviceMeta, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${meta.credential}` },
  });
  if (response.status === 401) throw new DeviceRejected();
  return response;
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as { error?: { message?: string } };
    return json.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

/** Descarrega a lista (completa sem `since`, incremental com `since`). Devolve a nova marca d'água. */
async function download(meta: DeviceMeta, since: string | null): Promise<string> {
  let cursor: string | null = null;
  let watermark: string | null = null;
  for (let page = 0; page < 500; page++) {
    const params = new URLSearchParams();
    if (since) params.set("since", since);
    if (cursor) params.set("cursor", cursor);
    const response = await deviceFetch(meta, `/api/checkin/offline/tickets?${params}`);
    if (!response.ok) throw new Error(await errorMessage(response, "Falha ao descarregar a lista offline."));
    const json = (await response.json()) as { watermark: string; items: OfflineTicket[]; nextCursor: string | null };
    // A marca d'água da PRIMEIRA página cobre todas as alterações feitas durante a descarga.
    watermark ??= json.watermark;
    await putTickets(json.items);
    cursor = json.nextCursor;
    if (!cursor) break;
  }
  return watermark ?? new Date().toISOString();
}

async function registerServiceWorker(scope: string): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope, updateViaCache: "none" });
    const worker = registration.active ?? registration.waiting ?? registration.installing;
    if (worker && worker.state !== "activated") {
      await new Promise<void>((resolve) => {
        const done = () => worker.state === "activated" && resolve();
        worker.addEventListener("statechange", done);
        window.setTimeout(resolve, 5000);
      });
    }
    // Ficheiros já carregados antes de o SW controlar a página.
    const urls = performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((u) => u.startsWith(`${location.origin}/_next/static/`));
    registration.active?.postMessage({ type: "cache-assets", urls });
  } catch {
    /* sem SW: o terminal continua a validar offline enquanto a página estiver aberta */
  }
}

async function unregisterServiceWorker(): Promise<void> {
  try {
    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations
          .filter((r) => [SESSION_SW_SCOPE, SHARED_SW_SCOPE].some((scope) => new URL(r.scope).pathname.startsWith(scope)))
          .map((r) => r.unregister()),
      );
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("vn-portaria-")).map((k) => caches.delete(k)));
    }
  } catch {
    /* melhor esforço */
  }
}

export function useOfflineTerminal(mode: TerminalMode) {
  const shared = mode.kind === "shared";
  const currentUserId = mode.kind === "session" ? mode.userId : null;
  const [status, setStatus] = useState<OfflineStatus>("loading");
  const [device, setDevice] = useState<DeviceMeta | null>(null);
  const [stats, setStats] = useState<LocalStats>({ tickets: 0, pending: 0, conflicts: 0 });
  const [busy, setBusy] = useState<null | "prepare" | "sync" | "end" | "shift">(null);
  const [error, setError] = useState<string | null>(null);
  const [operators, setOperators] = useState<ShiftOperator[]>([]);
  /** Resultado do último pedido do turno ao servidor (null = ainda não perguntou). */
  const [shiftReachable, setShiftReachable] = useState<boolean | null>(null);
  const deviceRef = useRef<DeviceMeta | null>(null);
  const syncing = useRef(false);

  const apply = useCallback(
    async (meta: DeviceMeta | null) => {
      deviceRef.current = meta;
      setDevice(meta);
      if (!meta) {
        setStatus("none");
        setStats({ tickets: 0, pending: 0, conflicts: 0 });
        return;
      }
      if (meta.rejected) setStatus("rejected");
      else if (shared) setStatus(meta.shared ? "ready" : "personal");
      else if (meta.shared) setStatus("shared");
      else setStatus(meta.userId !== currentUserId ? "foreign" : "ready");
      setStats(await localStats());
    },
    [currentUserId, shared],
  );

  const saveAndApply = useCallback(
    async (meta: DeviceMeta) => {
      await saveDevice(meta);
      await apply(meta);
    },
    [apply],
  );

  /** Quem está a validar neste terminal (sessão pessoal ou operador de turno). */
  const operatorId = shared ? (device ? (shiftOf(device)?.userId ?? null) : null) : currentUserId;

  useEffect(() => {
    if (!isOfflineSupported()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- capacidade do browser só é conhecida no cliente
      setStatus("unsupported");
      return;
    }
    getDevice()
      .then(apply)
      .catch(() => setStatus("unsupported"));
  }, [apply]);

  const markRejected = useCallback(async () => {
    const meta = deviceRef.current;
    if (!meta) return;
    const next = { ...meta, rejected: true };
    await saveDevice(next);
    await apply(next);
  }, [apply]);

  /** Envia leituras pendentes e atualiza a lista. Silencioso em falha de rede. */
  const syncNow = useCallback(
    async (opts: { manual?: boolean } = {}) => {
      const meta = deviceRef.current;
      if (!meta || meta.rejected || syncing.current) return;
      syncing.current = true;
      if (opts.manual) setBusy("sync");
      try {
        for (let round = 0; round < 50; round++) {
          const batch = await pendingScans(OFFLINE_SYNC_BATCH);
          if (batch.length === 0) break;
          const response = await deviceFetch(meta, "/api/checkin/offline/sync", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              scans: batch.map((s) => ({
                scanId: s.scanId,
                ticketId: s.ticketId,
                localResult: s.localResult,
                scannedAt: s.scannedAt,
                ...(s.operatorId ? { operatorId: s.operatorId } : {}),
              })),
            }),
          });
          if (!response.ok) throw new Error(await errorMessage(response, "Falha na sincronização."));
          const json = (await response.json()) as { results: { scanId: string; result: string; conflict: boolean }[] };
          await markScansSynced(json.results);
          if (batch.length < OFFLINE_SYNC_BATCH) break;
        }
        // Só a lista (manifesto) expira antes da janela de envio de leituras.
        if (Date.parse(meta.expiresAt) > Date.now()) {
          const watermark = await download(meta, meta.watermark);
          const next: DeviceMeta = {
            ...meta,
            watermark,
            lastRefreshAt: new Date().toISOString(),
            lastSyncAt: new Date().toISOString(),
          };
          await saveDevice(next);
          deviceRef.current = next;
          setDevice(next);
        }
        setError(null);
      } catch (e) {
        if (e instanceof DeviceRejected) {
          await markRejected();
          setError("O servidor recusou este terminal (revogado, expirado ou operador sem acesso).");
        } else if (opts.manual) {
          setError(e instanceof TypeError ? "Sem ligação ao servidor." : (e as Error).message);
        }
      } finally {
        syncing.current = false;
        if (opts.manual) setBusy(null);
        setStats(await localStats());
      }
    },
    [markRejected],
  );

  // Terminal partilhado: guarda a página /portaria e os seus ficheiros para abrir sem rede.
  useEffect(() => {
    if (shared && status === "ready") void registerServiceWorker(SHARED_SW_SCOPE);
  }, [shared, status]);

  /** Terminal partilhado: turno atual (o servidor manda quando há rede) e operadores com PIN. */
  const refreshShift = useCallback(async () => {
    const meta = deviceRef.current;
    if (!shared || !meta || meta.rejected) return;
    try {
      const response = await deviceFetch(meta, "/api/checkin/offline/shift");
      if (!response.ok) throw await apiError(response, "Falha ao obter o turno.");
      const json = (await response.json()) as { shift: DeviceMeta["shift"]; operators: ShiftOperator[] };
      setOperators(json.operators);
      setShiftReachable(true);
      const current = deviceRef.current;
      if (current && JSON.stringify(current.shift ?? null) !== JSON.stringify(json.shift)) {
        await saveAndApply({ ...current, shift: json.shift });
      }
    } catch (e) {
      if (e instanceof DeviceRejected) await markRejected();
      // Sem rede ou servidor indisponível: mantém-se o turno guardado.
      setShiftReachable(false);
    }
  }, [shared, markRejected, saveAndApply]);

  // Sincronização em segundo plano enquanto há rede.
  useEffect(() => {
    if (status !== "ready") return;
    const tick = () => {
      if (!navigator.onLine) return;
      void syncNow().then(() => refreshShift());
    };
    tick();
    const timer = window.setInterval(tick, BACKGROUND_INTERVAL_MS);
    window.addEventListener("online", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", tick);
    };
  }, [status, syncNow, refreshShift]);

  /** Abre o turno com o PIN. Devolve a mensagem de erro, ou null se abriu. */
  const startShift = useCallback(
    async (userId: string, pin: string): Promise<string | null> => {
      const meta = deviceRef.current;
      if (!meta) return "Terminal não preparado.";
      setBusy("shift");
      try {
        const response = await deviceFetch(meta, "/api/checkin/offline/shift", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId, pin }),
        });
        if (!response.ok) {
          const err = await apiError(response, "Não foi possível abrir o turno.");
          void refreshShift(); // atualiza o estado "bloqueado" na lista
          return err.message;
        }
        const { shift } = (await response.json()) as { shift: NonNullable<DeviceMeta["shift"]> };
        const current = deviceRef.current ?? meta;
        await saveAndApply({ ...current, shift });
        return null;
      } catch (e) {
        if (e instanceof DeviceRejected) {
          await markRejected();
          return "O servidor deixou de aceitar este terminal.";
        }
        return "Sem ligação: a troca de operador exige rede. O turno anterior mantém-se.";
      } finally {
        setBusy(null);
      }
    },
    [markRejected, refreshShift, saveAndApply],
  );

  /** Termina o turno (o terminal fica bloqueado à espera de PIN). Exige rede. */
  const endShift = useCallback(async (): Promise<string | null> => {
    const meta = deviceRef.current;
    if (!meta) return null;
    setBusy("shift");
    try {
      await syncNow();
      const response = await deviceFetch(meta, "/api/checkin/offline/shift", { method: "DELETE" });
      if (!response.ok) return (await apiError(response, "Não foi possível terminar o turno.")).message;
      await saveAndApply({ ...(deviceRef.current ?? meta), shift: null });
      void refreshShift();
      return null;
    } catch (e) {
      if (e instanceof DeviceRejected) {
        await markRejected();
        return null;
      }
      return "Sem ligação: o turno só pode ser terminado com rede.";
    } finally {
      setBusy(null);
    }
  }, [markRejected, refreshShift, saveAndApply, syncNow]);

  /**
   * Sessão pessoal → terminal partilhado: sincroniza, fecha o turno de quem preparou e marca o
   * terminal como partilhado. Quem chama termina depois a sessão e abre /portaria.
   */
  const handOver = useCallback(async (): Promise<string | null> => {
    const meta = deviceRef.current;
    if (!meta || shared) return "Terminal não preparado.";
    setBusy("shift");
    setError(null);
    try {
      await syncNow();
      const response = await deviceFetch(meta, "/api/checkin/offline/shift", { method: "DELETE" });
      if (!response.ok) return (await apiError(response, "Não foi possível entregar o terminal.")).message;
      await saveDevice({ ...(deviceRef.current ?? meta), shift: null, shared: true });
      await registerServiceWorker(SHARED_SW_SCOPE);
      return null;
    } catch (e) {
      if (e instanceof DeviceRejected) {
        await markRejected();
        return "O servidor deixou de aceitar este terminal.";
      }
      return "Sem ligação: a entrega do terminal exige rede.";
    } finally {
      setBusy(null);
    }
  }, [markRejected, shared, syncNow]);

  /**
   * Validação online. Na sessão pessoal usa a sessão; no terminal partilhado usa a credencial
   * do dispositivo e o turno aberto (evento e portaria impostos pelo servidor).
   */
  const validateOnline = useCallback(
    async (input: { value: string; scanId: string; eventId: string; gateId: string; signal: AbortSignal }): Promise<Response> => {
      const meta = deviceRef.current;
      if (!shared) {
        return fetch("/api/checkin/validate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventId: input.eventId, gateId: input.gateId || undefined, input: input.value, scanId: input.scanId }),
          cache: "no-store",
          signal: input.signal,
        });
      }
      if (!meta) throw new Error("Terminal não preparado.");
      let response: Response;
      try {
        response = await deviceFetch(meta, "/api/checkin/offline/validate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: input.value, scanId: input.scanId }),
          signal: input.signal,
        });
      } catch (e) {
        if (e instanceof DeviceRejected) {
          await markRejected();
          return new Response(JSON.stringify({ error: { message: "O servidor deixou de aceitar este terminal." } }), { status: 401 });
        }
        throw e;
      }
      if (response.status === 403) {
        // Turno fechado no servidor (PIN revogado, operador suspenso): bloqueia o terminal.
        const copy = response.clone();
        const err = await apiError(copy, "");
        if (err.details?.shift === "required") {
          await saveAndApply({ ...(deviceRef.current ?? meta), shift: null });
          void refreshShift();
        }
      }
      return response;
    },
    [markRejected, refreshShift, saveAndApply, shared],
  );

  const prepare = useCallback(
    async (input: { eventId: string; gateId: string | null; name: string }) => {
      setBusy("prepare");
      setError(null);
      try {
        const response = await fetch("/api/checkin/devices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventId: input.eventId, gateId: input.gateId ?? undefined, name: input.name }),
          cache: "no-store",
        });
        if (!response.ok) throw new Error(await errorMessage(response, "Não foi possível preparar o terminal."));
        const { credential, device: d } = (await response.json()) as {
          credential: string;
          device: Omit<DeviceMeta, "deviceId" | "credential" | "watermark" | "lastRefreshAt" | "lastSyncAt" | "rejected"> & { id: string };
        };
        await clearOfflineData();
        const meta: DeviceMeta = {
          deviceId: d.id,
          credential,
          name: d.name,
          eventId: d.eventId,
          eventTitle: d.eventTitle,
          gateId: d.gateId,
          gateName: d.gateName,
          userId: d.userId,
          operatorName: d.operatorName,
          shift: { userId: d.userId, name: d.operatorName, startedAt: new Date().toISOString() },
          expiresAt: d.expiresAt,
          watermark: null,
          lastRefreshAt: null,
          lastSyncAt: null,
          rejected: false,
        };
        await saveDevice(meta);
        const watermark = await download(meta, null);
        const ready = { ...meta, watermark, lastRefreshAt: new Date().toISOString() };
        await saveDevice(ready);
        await registerServiceWorker(SESSION_SW_SCOPE);
        await apply(ready);
      } catch (e) {
        setError(e instanceof TypeError ? "Sem ligação ao servidor." : (e as Error).message);
        // Preparação incompleta: não deixar um terminal "meio pronto".
        const meta = await getDevice().catch(() => null);
        if (meta && !meta.lastRefreshAt) {
          await clearOfflineData();
          await apply(null);
        }
      } finally {
        setBusy(null);
      }
    },
    [apply],
  );

  /** Sincroniza, revoga a credencial e apaga tudo. Recusa se houver leituras por enviar (salvo `force`). */
  const end = useCallback(
    async (opts: { force?: boolean } = {}) => {
      const meta = deviceRef.current;
      if (!meta) return;
      setBusy("end");
      setError(null);
      try {
        if (!meta.rejected) await syncNow();
        const { pending } = await localStats();
        if (pending > 0 && !opts.force) {
          setError(`Ainda há ${pending} leitura(s) por sincronizar. Ligue-se à rede e sincronize antes de terminar.`);
          return;
        }
        if (!meta.rejected) {
          try {
            await deviceFetch(meta, "/api/checkin/offline/device", { method: "DELETE" });
          } catch (e) {
            if (!(e instanceof DeviceRejected) && !opts.force) {
              setError("Sem ligação: não foi possível revogar a credencial no servidor.");
              return;
            }
          }
        }
        await clearOfflineData();
        await unregisterServiceWorker();
        await apply(null);
      } finally {
        setBusy(null);
      }
    },
    [apply, syncNow],
  );

  /** Validação local. Devolve null se o terminal não estiver pronto para este evento. */
  const validateLocal = useCallback(async (raw: string, scanId: string): Promise<LocalDecision | null> => {
    const meta = deviceRef.current;
    if (!meta || meta.rejected || !operatorId) return null;
    if (shared ? !meta.shared : meta.shared || meta.userId !== currentUserId) return null;
    const parsed = parseScanInput(raw);
    const hash = parsed.kind === "unknown" ? null : await sha256Hex(parsed.value);
    const decision = await decideAndRecord({
      scanId,
      index: parsed.kind === "qr" ? "q" : "c",
      hash,
      qrEventId: parsed.kind === "qr" ? parsed.eventId : null,
      eventId: meta.eventId,
      operatorId,
    });
    setStats(await localStats());
    return decision;
  }, [currentUserId, operatorId, shared]);

  /** Reflete localmente uma entrada confirmada online (reduz duplicados se a rede cair). */
  const noteOnlineCheckin = useCallback(async (publicCode: string) => {
    if (!deviceRef.current) return;
    const ticket = await findTicketByCodeHash(await sha256Hex(publicCode.toUpperCase()));
    if (ticket) await setTicketStatus(ticket.id, "CHECKED_IN");
  }, []);

  return {
    mode: mode.kind,
    status,
    device,
    stats,
    busy,
    error,
    operators,
    shiftReachable,
    operatorId,
    prepare,
    syncNow,
    end,
    validateLocal,
    validateOnline,
    noteOnlineCheckin,
    refreshShift,
    startShift,
    endShift,
    handOver,
  };
}
