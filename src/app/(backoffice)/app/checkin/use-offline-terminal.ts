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
} from "./offline-store";

/**
 * Estado e operações do modo offline do terminal (ADR-0009):
 * preparar (emparelhar + descarregar lista), atualizar, sincronizar, validar localmente e terminar.
 */

export type OfflineStatus = "loading" | "unsupported" | "none" | "ready" | "foreign" | "rejected";

const BACKGROUND_INTERVAL_MS = 30_000;
const SW_SCOPE = "/app/checkin";

class DeviceRejected extends Error {}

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

async function registerServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: SW_SCOPE, updateViaCache: "none" });
    const registration = await navigator.serviceWorker.ready;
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
      await Promise.all(registrations.filter((r) => new URL(r.scope).pathname.startsWith(SW_SCOPE)).map((r) => r.unregister()));
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("vn-portaria-")).map((k) => caches.delete(k)));
    }
  } catch {
    /* melhor esforço */
  }
}

export function useOfflineTerminal(currentUserId: string) {
  const [status, setStatus] = useState<OfflineStatus>("loading");
  const [device, setDevice] = useState<DeviceMeta | null>(null);
  const [stats, setStats] = useState<LocalStats>({ tickets: 0, pending: 0, conflicts: 0 });
  const [busy, setBusy] = useState<null | "prepare" | "sync" | "end">(null);
  const [error, setError] = useState<string | null>(null);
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
      setStatus(meta.rejected ? "rejected" : meta.userId !== currentUserId ? "foreign" : "ready");
      setStats(await localStats());
    },
    [currentUserId],
  );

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
              scans: batch.map((s) => ({ scanId: s.scanId, ticketId: s.ticketId, localResult: s.localResult, scannedAt: s.scannedAt })),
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

  // Sincronização em segundo plano enquanto há rede.
  useEffect(() => {
    if (status !== "ready") return;
    const tick = () => {
      if (navigator.onLine) void syncNow();
    };
    tick();
    const timer = window.setInterval(tick, BACKGROUND_INTERVAL_MS);
    window.addEventListener("online", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", tick);
    };
  }, [status, syncNow]);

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
        await registerServiceWorker();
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
    if (!meta || meta.rejected || meta.userId !== currentUserId) return null;
    const parsed = parseScanInput(raw);
    const hash = parsed.kind === "unknown" ? null : await sha256Hex(parsed.value);
    const decision = await decideAndRecord({
      scanId,
      index: parsed.kind === "qr" ? "q" : "c",
      hash,
      qrEventId: parsed.kind === "qr" ? parsed.eventId : null,
      eventId: meta.eventId,
    });
    setStats(await localStats());
    return decision;
  }, [currentUserId]);

  /** Reflete localmente uma entrada confirmada online (reduz duplicados se a rede cair). */
  const noteOnlineCheckin = useCallback(async (publicCode: string) => {
    if (!deviceRef.current) return;
    const ticket = await findTicketByCodeHash(await sha256Hex(publicCode.toUpperCase()));
    if (ticket) await setTicketStatus(ticket.id, "CHECKED_IN");
  }, []);

  return { status, device, stats, busy, error, prepare, syncNow, end, validateLocal, noteOnlineCheckin };
}
