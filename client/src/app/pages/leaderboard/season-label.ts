import { localeOf } from '../../i18n/translate';
import { Lang } from '../../i18n/types';

/** `YYYY-MM` (an IST calendar month, see the server's season.time.ts) to its year and month, or null. */
export function parseSeasonKey(key: string): { year: number; month: number } | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

/**
 * The month's name in the player's language, from `Intl`: "November 2026" /
 * "नवंबर 2026" (`long`), "Nov 2026" / "नव॰ 2026" (`short`). Formatted in UTC
 * on the 15th, so the viewer's own timezone can never nudge it into the
 * next or the last month.
 */
export function seasonMonthName(key: string, lang: Lang, style: 'long' | 'short' = 'long'): string {
  const ym = parseSeasonKey(key);
  if (!ym) return key;
  return new Intl.DateTimeFormat(localeOf(lang) ?? 'en-IN', { month: style, year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(ym.year, ym.month - 1, 15))
  );
}

/** A season badge id (`season-2026-11-1`) to its season and place, or null for any other badge. */
export function seasonBadgeOf(id: string): { key: string; place: 1 | 2 | 3 } | null {
  const m = /^season-(\d{4}-(?:0[1-9]|1[0-2]))-([123])$/.exec(id);
  return m ? { key: m[1], place: Number(m[2]) as 1 | 2 | 3 } : null;
}
