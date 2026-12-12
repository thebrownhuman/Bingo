/**
 * The login page's "Play as guest" room-code step. Lives with the login page
 * (a lazy chunk), not in core/invite.ts, so none of it lands in the initial bundle.
 */

/** Room codes are 4 characters from the server's alphabet (party.store.ts): no O/0/I/1. */
export const GUEST_CODE_LENGTH = 4;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE = new RegExp(`^[${CODE_CHARS}]{${GUEST_CODE_LENGTH}}$`);

/** A pasted invite link: `https://host/bingo/join/7K4P`, `/join/7k4p?x=1` and so on. */
const INVITE_LINK = /\/join\/([A-Za-z0-9]{4})(?:[/?#]|$)/;

export const GUEST_CODE_EMPTY = 'Enter the 4-character room code.';
export const GUEST_CODE_SHORT = 'Room codes have 4 characters.';
export const GUEST_CODE_BAD_CHAR = 'Room codes use letters and the digits 2–9. There is no O, 0, I or 1.';

/**
 * Tidies what was typed or pasted into the code box: a whole invite link
 * becomes its code; otherwise spaces and dashes go, letters go upper case,
 * and anything past 4 characters is dropped.
 */
export function normalizeGuestCode(raw: string): string {
  const linked = INVITE_LINK.exec(raw.trim());
  if (linked) return linked[1].toUpperCase();
  return raw.replace(/[\s-]+/g, '').toUpperCase().slice(0, GUEST_CODE_LENGTH);
}

/**
 * What's wrong with a (normalized) code, or null if it can be a room code.
 * `complete` also checks the length: off while typing, on when submitting.
 */
export function guestCodeError(code: string, complete: boolean): string | null {
  if ([...code].some((ch) => !CODE_CHARS.includes(ch))) return GUEST_CODE_BAD_CHAR;
  if (!complete) return null;
  if (code.length === 0) return GUEST_CODE_EMPTY;
  return CODE.test(code) ? null : GUEST_CODE_SHORT;
}
