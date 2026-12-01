/**
 * Regras do check-in offline (ADR-0009). Código puro e isomórfico: corre no terminal
 * (browser) e nos testes. A decisão offline é sempre PROVISÓRIA — o servidor reavalia
 * cada leitura na sincronização.
 */

export type OfflineTicketStatus = "VALID" | "CHECKED_IN" | "REFUNDED" | "CANCELLED";

export type LocalResult = "ACCEPTED" | "DUPLICATE" | "INVALID" | "REFUNDED" | "CANCELLED" | "WRONG_EVENT";

/** Entrada da lista offline. Sem email, sem token QR, sem dados de pagamento. */
export interface OfflineTicket {
  /** ID do bilhete */
  id: string;
  /** sha256 (hex) do token QR atual */
  q: string;
  /** sha256 (hex) do código público em maiúsculas */
  c: string;
  /** Nome do titular */
  n: string;
  /** Nome do lote */
  b: string;
  s: OfflineTicketStatus;
}

export interface OfflineScan {
  scanId: string;
  ticketId: string | null;
  localResult: LocalResult;
  /** ISO 8601, hora do terminal */
  scannedAt: string;
}

export const OFFLINE_MESSAGES: Record<LocalResult, string> = {
  ACCEPTED: "Aceite offline — será confirmado na sincronização.",
  DUPLICATE: "Bilhete já utilizado (registo local).",
  INVALID: "Bilhete não consta da lista offline deste evento.",
  REFUNDED: "Bilhete reembolsado — acesso recusado.",
  CANCELLED: "Bilhete cancelado — acesso recusado.",
  WRONG_EVENT: "Este bilhete pertence a outro evento.",
};

/** Decisão local para um bilhete encontrado (ou não) na lista offline. */
export function decideOffline(ticket: OfflineTicket | undefined, qrEventId: string | null, eventId: string): LocalResult {
  if (!ticket) return qrEventId && qrEventId !== eventId ? "WRONG_EVENT" : "INVALID";
  switch (ticket.s) {
    case "VALID":
      return "ACCEPTED";
    case "CHECKED_IN":
      return "DUPLICATE";
    case "REFUNDED":
      return "REFUNDED";
    case "CANCELLED":
      return "CANCELLED";
  }
}

const PUBLIC_CODE = /^TK-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

export type ParsedInput =
  | { kind: "qr"; value: string; eventId: string | null }
  | { kind: "code"; value: string }
  | { kind: "unknown" };

/**
 * Identifica o tipo de leitura. Para QR, extrai o ID do evento do payload SEM verificar a
 * assinatura — serve apenas para escolher a mensagem de recusa ("outro evento"); a aceitação
 * exige sempre que o hash do token conste da lista.
 */
export function parseScanInput(raw: string): ParsedInput {
  const value = raw.trim();
  if (value.startsWith("VN1.")) {
    const parts = value.split(".");
    let eventId: string | null = null;
    if (parts.length === 3 && value.length <= 512) {
      try {
        const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
        const e = (JSON.parse(json) as { e?: unknown }).e;
        if (typeof e === "string") eventId = e;
      } catch {
        /* payload ilegível: tratado como inválido */
      }
    }
    return { kind: "qr", value, eventId };
  }
  const code = value.toUpperCase();
  if (PUBLIC_CODE.test(code)) return { kind: "code", value: code };
  return { kind: "unknown" };
}

/**
 * Limita a hora reportada pelo terminal ao intervalo [início, agora]. A hora do terminal
 * só é usada para registo, nunca para decidir.
 */
export function clampScannedAt(reported: Date, min: Date, now: Date): Date {
  const t = reported.getTime();
  if (Number.isNaN(t)) return now;
  return new Date(Math.min(Math.max(t, min.getTime()), now.getTime()));
}

/** Janela adicional para enviar leituras depois de a lista offline expirar. */
export const OFFLINE_SYNC_GRACE_MS = 72 * 60 * 60 * 1000;
/** O dispositivo pode descarregar a lista até ao fim do evento + 12 h. */
export const OFFLINE_VALIDITY_AFTER_END_MS = 12 * 60 * 60 * 1000;
/** Sobreposição na atualização incremental (transações que fecham fora de ordem). */
export const OFFLINE_DELTA_OVERLAP_MS = 30 * 1000;
export const OFFLINE_PAGE_SIZE = 2000;
export const OFFLINE_SYNC_BATCH = 200;
