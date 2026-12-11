/**
 * Guest display names, checked the same way the server does
 * (server/src/guest/guest.identity.ts), so a bad name is caught before the
 * request. The server stays the authority.
 */
export const GUEST_NAME_MIN = 2;
export const GUEST_NAME_MAX = 20;
const GUEST_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.'-]*$/;

export const GUEST_NAME_HINT = `${GUEST_NAME_MIN}-${GUEST_NAME_MAX} characters: letters, numbers, spaces, _ - . or '`;

/** Trims and collapses runs of spaces, as the server does. */
export function tidyGuestName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** What's wrong with a name, in words, or null when it's fine. */
export function guestNameError(raw: string): string | null {
  const name = tidyGuestName(raw);
  if (!name) return 'Enter a name.';
  if (name.length < GUEST_NAME_MIN) return `Use at least ${GUEST_NAME_MIN} characters.`;
  if (name.length > GUEST_NAME_MAX) return `Use at most ${GUEST_NAME_MAX} characters.`;
  if (!GUEST_NAME_PATTERN.test(name)) return "Use letters, numbers, spaces, _ - . or ', starting with a letter or number.";
  return null;
}
