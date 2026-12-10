"use client";

import {
  decideOffline,
  type LocalResult,
  type OfflineScan,
  type OfflineTicket,
  type OfflineTicketStatus,
} from "@/modules/checkin/domain/offline";

/**
 * Armazenamento local do terminal offline (IndexedDB). Contém a lista offline do evento
 * (sem emails nem tokens), as leituras por sincronizar e a credencial do dispositivo.
 * Apagado por completo ao terminar o modo offline (ADR-0009).
 */

const DB_NAME = "vn-portaria";
const DB_VERSION = 1;

export interface DeviceMeta {
  deviceId: string;
  credential: string;
  name: string;
  eventId: string;
  eventTitle: string;
  gateId: string | null;
  gateName: string | null;
  /** Quem preparou o terminal. */
  userId: string;
  operatorName: string;
  /**
   * Operador de turno (ADR-0013). Sem rede, mantém-se quem estava; trocar exige servidor.
   * undefined em terminais preparados antes do PIN de turno = quem preparou.
   */
  shift?: { userId: string; name: string; startedAt: string } | null;
  expiresAt: string;
  /** Entregue como terminal partilhado (/portaria): só valida com operador de turno. */
  shared?: boolean;
  /** Marca d'água da última atualização completa (incremental a partir daqui). */
  watermark: string | null;
  lastRefreshAt: string | null;
  lastSyncAt: string | null;
  /** O servidor deixou de aceitar a credencial (revogado/expirado). */
  rejected: boolean;
}

export interface ScanRecord extends OfflineScan {
  /** Operador de turno quando leu (ADR-0013). */
  operatorId?: string;
  /** 1 = por sincronizar; 0 = confirmado pelo servidor. */
  pending: 0 | 1;
  holderName: string | null;
  batchName: string | null;
  serverResult?: string;
  conflict?: boolean;
}

export interface LocalDecision {
  result: LocalResult;
  ticket: OfflineTicket | null;
  scan: ScanRecord;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Transação cancelada"));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function isOfflineSupported(): boolean {
  return typeof indexedDB !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
}

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("meta");
      const tickets = db.createObjectStore("tickets", { keyPath: "id" });
      tickets.createIndex("q", "q", { unique: false });
      tickets.createIndex("c", "c", { unique: false });
      const scans = db.createObjectStore("scans", { keyPath: "scanId" });
      scans.createIndex("pending", "pending", { unique: false });
      scans.createIndex("scannedAt", "scannedAt", { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Operador de turno guardado no terminal (terminais antigos: quem preparou). */
export function shiftOf(meta: DeviceMeta): { userId: string; name: string; startedAt: string } | null {
  if (meta.shift === undefined) return { userId: meta.userId, name: meta.operatorName, startedAt: meta.lastRefreshAt ?? meta.expiresAt };
  return meta.shift;
}

export async function getDevice(): Promise<DeviceMeta | null> {
  const db = await open();
  return ((await promisify(db.transaction("meta").objectStore("meta").get("device"))) as DeviceMeta | undefined) ?? null;
}

export async function saveDevice(meta: DeviceMeta): Promise<void> {
  const db = await open();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(meta, "device");
  await done(tx);
}

export async function putTickets(items: OfflineTicket[]): Promise<void> {
  if (items.length === 0) return;
  const db = await open();
  const tx = db.transaction("tickets", "readwrite");
  const store = tx.objectStore("tickets");
  for (const item of items) store.put(item);
  await done(tx);
}

export async function setTicketStatus(id: string, status: OfflineTicketStatus): Promise<void> {
  const db = await open();
  const tx = db.transaction("tickets", "readwrite");
  const store = tx.objectStore("tickets");
  const ticket = (await promisify(store.get(id))) as OfflineTicket | undefined;
  if (ticket && ticket.s !== status) store.put({ ...ticket, s: status });
  await done(tx);
}

export async function findTicketByCodeHash(hash: string): Promise<OfflineTicket | null> {
  const db = await open();
  return ((await promisify(db.transaction("tickets").objectStore("tickets").index("c").get(hash))) as OfflineTicket | undefined) ?? null;
}

/**
 * Decide e regista uma leitura numa única transação (tickets + scans): duas leituras
 * seguidas do mesmo bilhete nunca são ambas aceites neste terminal.
 */
export async function decideAndRecord(input: {
  scanId: string;
  index: "q" | "c";
  hash: string | null;
  qrEventId: string | null;
  eventId: string;
  operatorId: string;
}): Promise<LocalDecision> {
  const db = await open();
  const tx = db.transaction(["tickets", "scans"], "readwrite");
  const tickets = tx.objectStore("tickets");
  const scans = tx.objectStore("scans");
  const decision = await new Promise<LocalDecision>((resolve, reject) => {
    const finish = (ticket: OfflineTicket | null) => {
      const result = decideOffline(ticket ?? undefined, input.qrEventId, input.eventId);
      if (ticket && result === "ACCEPTED") tickets.put({ ...ticket, s: "CHECKED_IN" });
      const scan: ScanRecord = {
        scanId: input.scanId,
        ticketId: ticket?.id ?? null,
        localResult: result,
        scannedAt: new Date().toISOString(),
        operatorId: input.operatorId,
        pending: 1,
        holderName: ticket?.n ?? null,
        batchName: ticket?.b ?? null,
      };
      scans.put(scan);
      resolve({ result, ticket, scan });
    };
    if (!input.hash) return finish(null);
    const request = tickets.index(input.index).get(input.hash);
    request.onsuccess = () => finish((request.result as OfflineTicket | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
  await done(tx);
  return decision;
}

export async function pendingScans(limit: number): Promise<ScanRecord[]> {
  const db = await open();
  const index = db.transaction("scans").objectStore("scans").index("pending");
  return (await promisify(index.getAll(IDBKeyRange.only(1), limit))) as ScanRecord[];
}

export async function markScansSynced(results: { scanId: string; result: string; conflict: boolean }[]): Promise<void> {
  const db = await open();
  const tx = db.transaction("scans", "readwrite");
  const store = tx.objectStore("scans");
  for (const r of results) {
    const request = store.get(r.scanId);
    request.onsuccess = () => {
      const scan = request.result as ScanRecord | undefined;
      if (scan) store.put({ ...scan, pending: 0, serverResult: r.result, conflict: r.conflict });
    };
  }
  await done(tx);
}

export interface LocalStats {
  tickets: number;
  pending: number;
  conflicts: number;
}

export async function localStats(): Promise<LocalStats> {
  const db = await open();
  const tx = db.transaction(["tickets", "scans"]);
  const [tickets, pending, all] = await Promise.all([
    promisify(tx.objectStore("tickets").count()),
    promisify(tx.objectStore("scans").index("pending").count(IDBKeyRange.only(1))),
    promisify(tx.objectStore("scans").getAll()) as Promise<ScanRecord[]>,
  ]);
  return { tickets, pending, conflicts: all.filter((s) => s.conflict).length };
}

/** Apaga lista, leituras e credencial deste terminal. */
export async function clearOfflineData(): Promise<void> {
  const db = await open();
  const tx = db.transaction(["meta", "tickets", "scans"], "readwrite");
  tx.objectStore("meta").clear();
  tx.objectStore("tickets").clear();
  tx.objectStore("scans").clear();
  await done(tx);
}
