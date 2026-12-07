/**
 * Datas: guardadas em UTC; introduzidas e apresentadas no fuso horário do evento.
 * Sem dependências externas — usa Intl.
 */

export const SUPPORTED_TIMEZONES = [
  { id: "Europe/Lisbon", label: "Lisboa (Portugal continental)" },
  { id: "Atlantic/Madeira", label: "Madeira" },
  { id: "Atlantic/Azores", label: "Açores" },
  { id: "Africa/Luanda", label: "Luanda (Angola)" },
] as const;

export type SupportedTimezone = (typeof SUPPORTED_TIMEZONES)[number]["id"];

export function isSupportedTimezone(tz: string): tz is SupportedTimezone {
  return SUPPORTED_TIMEZONES.some((t) => t.id === tz);
}

/** Offset (ms) do fuso `timeZone` no instante `date`. */
function offsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Converte "YYYY-MM-DDTHH:mm" (hora local do fuso indicado) para um Date UTC.
 * Resolve corretamente mudanças de hora (DST) por duas iterações.
 */
export function zonedLocalToUtc(local: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) throw new Error("Formato de data/hora inválido");
  const [, y, mo, d, h, mi] = match.map(Number);
  const naiveUtc = Date.UTC(y, mo - 1, d, h, mi);
  let guess = naiveUtc - offsetMs(new Date(naiveUtc), timeZone);
  guess = naiveUtc - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

/** Inverso de `zonedLocalToUtc`: instante UTC → "YYYY-MM-DDTHH:mm" na hora local do fuso (para inputs). */
export function utcToZonedLocal(date: Date, timeZone: string): string {
  const local = new Date(Math.floor(date.getTime() / 60_000) * 60_000 + offsetMs(date, timeZone));
  return local.toISOString().slice(0, 16);
}

/** Formata um instante no fuso do evento (pt-PT). */
export function formatInZone(date: Date, timeZone: string, opts?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("pt-PT", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
    ...opts,
  }).format(date);
}

export function formatDateRange(start: Date, end: Date, timeZone: string): string {
  const day = (d: Date) => formatInZone(d, timeZone, { dateStyle: "long", timeStyle: undefined });
  const time = (d: Date) => formatInZone(d, timeZone, { dateStyle: undefined, timeStyle: "short" });
  const sameDay = day(start) === day(end);
  return sameDay ? `${day(start)}, ${time(start)}–${time(end)}` : `${day(start)} – ${day(end)}`;
}
