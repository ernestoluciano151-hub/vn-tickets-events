/**
 * Dinheiro em unidades mínimas inteiras (bigint) associado sempre a um código ISO 4217.
 * Nunca usar `number`/float para valores financeiros.
 * A precisão por moeda está centralizada aqui (ISO 4217: EUR=2, AOA=2).
 */

export const CURRENCIES = {
  EUR: { minorUnits: 2, locale: "pt-PT", symbol: "€" },
  AOA: { minorUnits: 2, locale: "pt-AO", symbol: "Kz" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export interface Money {
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
}

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

export function money(amountMinor: bigint, currency: CurrencyCode): Money {
  return { amountMinor, currency };
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Moedas diferentes: ${a.currency} vs ${b.currency} (conversão implícita proibida)`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function multiplyMoney(a: Money, quantity: number): Money {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new MoneyError("A quantidade tem de ser um inteiro não negativo");
  }
  return money(a.amountMinor * BigInt(quantity), a.currency);
}

export function sumMoney(values: readonly Money[], currency: CurrencyCode): Money {
  return values.reduce((acc, v) => addMoney(acc, v), money(0n, currency));
}

/**
 * Converte um valor decimal introduzido pelo utilizador ("95", "95,5", "1 250,00", "1250.00")
 * para unidades mínimas, sem passar por float. Rejeita casas decimais a mais.
 */
export function parseMajorToMinor(input: string, currency: CurrencyCode): bigint {
  const { minorUnits } = CURRENCIES[currency];
  const normalized = input.trim().replace(/[\s ]/g, "");
  if (!/^\d{1,13}([.,]\d+)?$/.test(normalized)) {
    throw new MoneyError("Valor monetário inválido");
  }
  const [intPart, fracPart = ""] = normalized.split(/[.,]/);
  if (fracPart.length > minorUnits) {
    throw new MoneyError(`Máximo de ${minorUnits} casas decimais para ${currency}`);
  }
  const frac = fracPart.padEnd(minorUnits, "0");
  return BigInt(intPart) * 10n ** BigInt(minorUnits) + BigInt(frac || "0");
}

/** Representação decimal exata ("1234.50") — útil para Intl e integrações. */
export function toDecimalString(value: Money): string {
  const { minorUnits } = CURRENCIES[value.currency];
  const negative = value.amountMinor < 0n;
  const abs = negative ? -value.amountMinor : value.amountMinor;
  const base = 10n ** BigInt(minorUnits);
  const intPart = abs / base;
  const fracPart = (abs % base).toString().padStart(minorUnits, "0");
  const body = minorUnits > 0 ? `${intPart}.${fracPart}` : `${intPart}`;
  return negative ? `-${body}` : body;
}

export function formatMoney(value: Money): string {
  const cfg = CURRENCIES[value.currency];
  const formatter = new Intl.NumberFormat(cfg.locale, {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: cfg.minorUnits,
    maximumFractionDigits: cfg.minorUnits,
  });
  // Intl aceita strings decimais exatas (sem perda de precisão por float).
  return formatter.format(toDecimalString(value) as Intl.StringNumericLiteral);
}
