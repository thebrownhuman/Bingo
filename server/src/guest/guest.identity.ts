import { randomUUID } from 'crypto';

/**
 * Guest players: someone who opened an invite link and joined without an
 * account. A guest's user id is `guest-<uuid>`. Account ids are bare UUIDs
 * (see the admin create route and the seed), so the prefix can never collide
 * with a real account and every layer can tell a guest apart from the id
 * alone, as a backstop to the explicit `guest` flag on a seat.
 */
export const GUEST_ID_PREFIX = 'guest-';

export function newGuestId(): string {
  return `${GUEST_ID_PREFIX}${randomUUID()}`;
}

export function isGuestId(userId: unknown): boolean {
  return typeof userId === 'string' && userId.startsWith(GUEST_ID_PREFIX);
}

export const GUEST_NAME_MIN = 2;
export const GUEST_NAME_MAX = 20;
/**
 * Same alphabet as account usernames (ASCII letters, digits, '_', '-', '.'),
 * plus single spaces and an apostrophe so "Mary Ann" and "O'Neil" work.
 * Plain ASCII keeps look-alike letters from other scripts out, so a guest
 * can't copy a real player's name with a homoglyph. Must start with a letter
 * or digit.
 */
const GUEST_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.'-]*$/;

export const GUEST_NAME_RULE_MESSAGE = `Name must be ${GUEST_NAME_MIN}-${GUEST_NAME_MAX} characters: letters, numbers, spaces, '_', '-', '.' or an apostrophe, starting with a letter or number.`;

/** Trims and collapses runs of spaces. Returns the cleaned name, or null when it breaks the rules. */
export function cleanGuestName(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 100) return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < GUEST_NAME_MIN || name.length > GUEST_NAME_MAX) return null;
  return GUEST_NAME_PATTERN.test(name) ? name : null;
}

/** Display names compare case-insensitively and ignoring spacing, so "Ana" and " ANA " clash. */
export function sameDisplayName(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a) === norm(b);
}

/** Someone in the room already goes by this name. */
export const GUEST_NAME_TAKEN_ERROR = 'Someone in this room already uses that name. Pick another.';
/** A guest tried to create a room. */
export const GUEST_CREATE_ERROR = "Guests can't create rooms. Sign in to host one.";
/** A guest tried to join (or rejoin) a room their guest pass is not for. */
export const GUEST_OTHER_ROOM_ERROR = 'Your guest pass only works for the room you were invited to.';
/** A guest tried a host-only action. A guest is never host. */
export const GUEST_HOST_ONLY_ERROR = 'Only the host can do that.';
