/**
 * Regras puras do PIN de turno (ADR-0013). Código isomórfico: corre no terminal partilhado
 * (formatação e validação do que se escreve) e no servidor.
 */

export const SHIFT_PIN_LENGTH = 6;
/** Tentativas falhadas seguidas que bloqueiam o PIN (CHECK na BD: 0 a 5). */
export const SHIFT_PIN_MAX_ATTEMPTS = 5;

/** "849 210", "849-210" ou "849210" → "849210"; null se não tiver exatamente 6 dígitos. */
export function normalizeShiftPin(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** "849210" → "849-210" (mais fácil de ditar e de copiar). */
export function formatShiftPin(pin: string): string {
  return `${pin.slice(0, 3)}-${pin.slice(3)}`;
}

export type ShiftPinState = "active" | "locked" | "expired" | "revoked";

export function shiftPinState(
  pin: { revokedAt: Date | null; lockedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
): ShiftPinState {
  if (pin.revokedAt) return "revoked";
  if (pin.lockedAt) return "locked";
  if (pin.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

/** Mensagem depois de um PIN errado. */
export function failedPinMessage(failedAttempts: number): string {
  const left = SHIFT_PIN_MAX_ATTEMPTS - failedAttempts;
  if (left <= 0) return "PIN bloqueado depois de 5 tentativas erradas. Peça um novo PIN ao chefe de portaria.";
  return left === 1 ? "PIN incorreto. Resta 1 tentativa antes do bloqueio." : `PIN incorreto. Restam ${left} tentativas antes do bloqueio.`;
}

/**
 * A quem atribuir uma leitura offline. O operador indicado pelo terminal só é aceite se tiver
 * tido um turno neste terminal; caso contrário, vale o turno registado no servidor à hora da
 * leitura e, em último caso, quem preparou o terminal.
 */
export function attributeScan(
  shifts: readonly { userId: string; startedAt: Date; endedAt: Date | null }[],
  claimedOperatorId: string | undefined,
  scannedAt: Date,
  fallbackUserId: string,
): string {
  if (claimedOperatorId && shifts.some((s) => s.userId === claimedOperatorId)) return claimedOperatorId;
  const t = scannedAt.getTime();
  const covering = shifts.find((s) => s.startedAt.getTime() <= t && (!s.endedAt || t < s.endedAt.getTime()));
  return covering?.userId ?? fallbackUserId;
}
