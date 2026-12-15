import type { CurrencyCode } from "@/shared/domain/money";

/**
 * Regras puras da carteira e dos levantamentos (ADR-0016).
 */

/** Dias depois do fim do evento em que a receita fica retida (reembolsos tardios, disputas). */
export const PAYOUT_HOLD_DAYS = 7;
const HOLD_MS = PAYOUT_HOLD_DAYS * 86_400_000;

/** Depois de mudar a conta de destino, os levantamentos ficam bloqueados durante 24 horas. */
export const PAYOUT_ACCOUNT_COOLDOWN_MS = 24 * 3_600_000;

/** Um levantamento em transferência sem referência do banco pode ser repetido ao fim de 2 minutos. */
export const PAYOUT_STUCK_AFTER_MS = 2 * 60_000;

/** Valor mínimo de cada levantamento, em unidades mínimas. */
export const PAYOUT_MIN_MINOR: Record<CurrencyCode, bigint> = {
  AOA: 500_000n, // 5 000,00 Kz
  EUR: 1_000n, // 10,00 €
};

export const PAYOUT_REJECTION_MIN = 5;
export const PAYOUT_REJECTION_MAX = 300;

/** Estados em que um levantamento ainda reserva saldo. */
export const OPEN_PAYOUT_STATUSES = ["REQUESTED", "APPROVED", "PROCESSING", "FAILED"] as const;

/* ------------------------------------------------------------------ IBAN */

/** Comprimento do IBAN nos países onde a plataforma opera; os outros aceitam 15–34. */
const IBAN_LENGTH: Record<string, number> = { AO: 25, PT: 25 };

export type IbanResult = { ok: true; country: string; masked: string } | { ok: false; error: string };

/** Valida um IBAN (formato, comprimento do país e dígitos de controlo mod-97). Nunca devolve o IBAN completo. */
export function parseIban(raw: string, currency: CurrencyCode): IbanResult {
  const iban = raw.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return { ok: false, error: "IBAN inválido. Confirme as letras e os números." };
  const country = iban.slice(0, 2);
  const expected = IBAN_LENGTH[country];
  if (expected !== undefined && iban.length !== expected) {
    return { ok: false, error: `Um IBAN de ${country} tem ${expected} caracteres.` };
  }
  if (currency === "AOA" && country !== "AO") return { ok: false, error: "Levantamentos em kwanzas exigem um IBAN angolano (AO)." };
  if (!ibanChecksumValid(iban)) return { ok: false, error: "IBAN inválido: os dígitos de controlo não batem certo." };
  return { ok: true, country, masked: maskIban(iban) };
}

function ibanChecksumValid(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

/** "PT50000201231234567890154" → "PT50 •••• 0154". */
export function maskIban(iban: string): string {
  return `${iban.slice(0, 4)} •••• ${iban.slice(-4)}`;
}

/* ------------------------------------------------------------------ retenção e saldo */

export interface EventNet {
  eventId: string;
  status: string;
  endsAt: Date;
  /** Vendas menos reembolsos confirmados (ledger). */
  netMinor: bigint;
}

/** Data a partir da qual a receita do evento pode ser levantada (null = evento cancelado, retida). */
export function eventReleaseAt(event: { status: string; endsAt: Date }): Date | null {
  if (event.status === "CANCELLED") return null;
  return new Date(event.endsAt.getTime() + HOLD_MS);
}

export function isEventReleased(event: { status: string; endsAt: Date }, now: Date): boolean {
  const at = eventReleaseAt(event);
  return at !== null && at.getTime() <= now.getTime();
}

export interface WalletInputs {
  /** Soma de todo o ledger da organização nesta moeda (vendas, estornos, levantamentos pagos…). */
  ledgerMinor: bigint;
  events: readonly EventNet[];
  /** Reembolsos ainda não confirmados (pedidos, em curso ou falhados) de eventos já libertados. */
  pendingRefundsReleasedMinor: bigint;
  /** Levantamentos em aberto (pedidos, em transferência ou falhados). */
  openPayoutsMinor: bigint;
}

export interface WalletBalance {
  ledgerMinor: bigint;
  heldMinor: bigint;
  reservedRefundsMinor: bigint;
  openPayoutsMinor: bigint;
  /** Pode ser negativo (reembolso depois de um levantamento): nesse caso não há levantamentos. */
  availableMinor: bigint;
}

/**
 * Disponível = ledger − receita retida (eventos por libertar) − reembolsos em curso de eventos
 * libertados − levantamentos em aberto. A receita retida de um evento é o seu líquido positivo:
 * os reembolsos em curso desse evento já estão dentro dela.
 */
export function computeWallet(input: WalletInputs, now: Date): WalletBalance {
  let held = 0n;
  for (const e of input.events) {
    if (!isEventReleased(e, now) && e.netMinor > 0n) held += e.netMinor;
  }
  return {
    ledgerMinor: input.ledgerMinor,
    heldMinor: held,
    reservedRefundsMinor: input.pendingRefundsReleasedMinor,
    openPayoutsMinor: input.openPayoutsMinor,
    availableMinor: input.ledgerMinor - held - input.pendingRefundsReleasedMinor - input.openPayoutsMinor,
  };
}

/** Os levantamentos ficam bloqueados nas 24 h seguintes a uma mudança de conta. */
export function accountCooldownEndsAt(accountUpdatedAt: Date): Date {
  return new Date(accountUpdatedAt.getTime() + PAYOUT_ACCOUNT_COOLDOWN_MS);
}
