/**
 * Guest display names, checked the same way the server does
 * (server/src/guest/guest.identity.ts), so a bad name is caught before the
 * request. The server stays the authority.
 */
import { translate } from '../i18n/translate';
import { Lang } from '../i18n/types';

export const GUEST_NAME_MIN = 2;
export const GUEST_NAME_MAX = 20;
const GUEST_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.'-]*$/;

export const GUEST_NAME_HINT = `${GUEST_NAME_MIN}-${GUEST_NAME_MAX} characters: letters, numbers, spaces, _ - . or '`;

export function guestNameHint(lang: Lang = 'en'): string {
  return translate(lang, 'gname.hint', { min: GUEST_NAME_MIN, max: GUEST_NAME_MAX });
}

/** Trims and collapses runs of spaces, as the server does. */
export function tidyGuestName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** What's wrong with a name, in words, or null when it's fine. */
export function guestNameError(raw: string, lang: Lang = 'en'): string | null {
  const name = tidyGuestName(raw);
  if (!name) return translate(lang, 'gname.empty');
  if (name.length < GUEST_NAME_MIN) return translate(lang, 'gname.short', { n: GUEST_NAME_MIN });
  if (name.length > GUEST_NAME_MAX) return translate(lang, 'gname.long', { n: GUEST_NAME_MAX });
  if (!GUEST_NAME_PATTERN.test(name)) return translate(lang, 'gname.chars');
  return null;
}
