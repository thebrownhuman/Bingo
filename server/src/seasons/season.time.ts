/**
 * Season calendar: a season is a calendar month in IST (Asia/Kolkata).
 * India has no daylight saving, so IST is a fixed UTC+05:30 and month edges
 * are plain arithmetic: no Intl or timezone database is needed on the server.
 * A season is named by its key, `YYYY-MM` ("2026-11").
 */
export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const KEY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** A parsed season key. */
export interface YearMonth {
  year: number;
  /** 1 to 12. */
  month: number;
}

export function formatKey({ year, month }: YearMonth): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** `YYYY-MM` to its parts; null for anything that is not exactly that (year 0000 included). */
export function parseKey(key: unknown): YearMonth | null {
  if (typeof key !== 'string') return null;
  const m = KEY_PATTERN.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  return year >= 1 ? { year, month: Number(m[2]) } : null;
}

/** The season an instant falls in: the IST calendar month of `ms`. */
export function seasonKeyOf(ms: number): string {
  const ist = new Date(ms + IST_OFFSET_MS);
  return formatKey({ year: ist.getUTCFullYear(), month: ist.getUTCMonth() + 1 });
}

/** Epoch ms of the first instant of the season (00:00 IST on the 1st). */
export function seasonStart(key: string): number {
  const ym = parseKey(key);
  if (!ym) throw new RangeError(`bad season key: ${String(key)}`);
  return Date.UTC(ym.year, ym.month - 1, 1) - IST_OFFSET_MS;
}

/** Epoch ms of the first instant after the season; the season is [start, end). */
export function seasonEnd(key: string): number {
  return seasonStart(nextKey(key));
}

export function nextKey(key: string): string {
  const ym = parseKey(key);
  if (!ym) throw new RangeError(`bad season key: ${String(key)}`);
  return ym.month === 12 ? formatKey({ year: ym.year + 1, month: 1 }) : formatKey({ year: ym.year, month: ym.month + 1 });
}

/** Every key from `from` to `to`, both included, oldest first; empty when `from` is after `to`. */
export function keysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = from; k <= to; k = nextKey(k)) out.push(k);
  return out;
}

/** Month and year of a key in English, "Nov 2026" (server-side names; the client names them in the chosen language). */
export function seasonLabel(key: string): string {
  const ym = parseKey(key);
  if (!ym) return key;
  return new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(ym.year, ym.month - 1, 15)));
}
