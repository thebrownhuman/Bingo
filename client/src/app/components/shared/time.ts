const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

import { Lang } from '../../i18n/types';
import { translate } from '../../i18n/translate';

const formats: Record<Lang, Intl.RelativeTimeFormat> = {
  en: new Intl.RelativeTimeFormat('en', { numeric: 'auto' }),
  hi: new Intl.RelativeTimeFormat('hi', { numeric: 'auto' }),
};

/** "just now", "5 minutes ago", "yesterday", "last week", "3 months ago". */
export function timeAgo(iso: string, now = Date.now(), lang: Lang = 'en'): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const seconds = Math.round((then - now) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return formats[lang].format(Math.round(seconds / size), unit);
  }
  return translate(lang, 'common.justNow');
}
