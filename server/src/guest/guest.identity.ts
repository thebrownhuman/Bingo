import { createHash, randomUUID } from 'crypto';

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

/**
 * "Bot 1", "bot 12": the names practice bots get. Guests can't pick one, so
 * nobody passes as a bot (or makes a bot's name clash later).
 */
export function isBotStyleName(name: string): boolean {
  return /^bot\s*\d+$/i.test(name.trim());
}

/**
 * What a room keeps of a guest's browser: a SHA-256 of the device id the
 * client sends (a random id it keeps in localStorage), never the id itself,
 * which also works as a same-browser session takeover key. Null for a
 * missing or malformed id.
 */
export function deviceKey(deviceId: unknown): string | null {
  if (typeof deviceId !== 'string' || deviceId.length === 0 || deviceId.length > 128) return null;
  return createHash('sha256').update(`bingo-device/v1:${deviceId}`).digest('hex').slice(0, 32);
}

/** Someone in the room already goes by this name. */
export const GUEST_NAME_TAKEN_ERROR = 'Someone in this room already uses that name. Pick another.';
/** How many kicked guests (and browsers) a room remembers; the oldest are forgotten first. */
export const MAX_KICKED_GUESTS = 200;

/** A guest asked for a "Bot <n>" name. */
export const GUEST_BOT_NAME_ERROR = 'Names like "Bot 1" are kept for practice bots. Pick another.';
/** A guest the host kicked tries to come back to the same room. */
export const GUEST_KICKED_ERROR = 'The host removed you from this room, so you can\'t join it again.';
/** A guest tried to create a room. */
export const GUEST_CREATE_ERROR = "Guests can't create rooms. Sign in to host one.";
/** A guest tried to join (or rejoin) a room their guest pass is not for. */
export const GUEST_OTHER_ROOM_ERROR = 'Your guest pass only works for the room you were invited to.';
/** A guest tried a host-only action. A guest is never host. */
export const GUEST_HOST_ONLY_ERROR = 'Only the host can do that.';
