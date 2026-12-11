import { SocketAck } from './models';

/**
 * Pure helpers behind SocketService, kept framework-free so they can be unit
 * tested without a socket or Angular injector.
 */

/** How long to wait for a server ack before giving up and freeing the UI. */
export const ACK_TIMEOUT_MS = 8_000;

export const DEVICE_ID_KEY = 'bingo-device-id';

export const ACK_TIMEOUT_MESSAGE = 'The server did not respond. Check your connection and try again.';
export const NOT_CONNECTED_MESSAGE = 'Not connected to the server. Try again in a moment.';
export const SESSION_EXPIRED_MESSAGE = 'Session expired, please sign in again.';
/** Shown on the join screen when a guest pass stops working (expired, or its room is gone). */
export const GUEST_PASS_ENDED_MESSAGE = 'Your guest pass has ended. Join again with a name, or sign in.';
/** `data.code` on a refused handshake for a guest pass whose room is gone. */
export const GUEST_PASS_ENDED_CODE = 'guest_pass_ended';

/**
 * Turns a rejected `emitWithAck` into a failed ack, so every caller's
 * existing `if (!ack.ok) showError(...)` path also covers timeouts and lost
 * connections, and nothing awaits forever.
 */
export function ackFromError(err: unknown): SocketAck {
  const message = err instanceof Error ? err.message : String(err);
  if (/timed out/i.test(message)) return { ok: false, error: ACK_TIMEOUT_MESSAGE, timedOut: true };
  return { ok: false, error: NOT_CONNECTED_MESSAGE };
}

/**
 * Code and message the server answers with (a REST 403, or a refused socket
 * handshake) while the account must change its password before anything else.
 */
export const PASSWORD_CHANGE_REQUIRED_CODE = 'password_change_required';
export const PASSWORD_CHANGE_REQUIRED_MESSAGE = 'Password change required.';

/** Whether a `connect_error` is the server refusing the socket until the password is changed (the token itself is fine). */
export function isPasswordChangeConnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; type?: unknown; data?: { code?: unknown } };
  if (typeof e.type === 'string') return false;
  return e.data?.code === PASSWORD_CHANGE_REQUIRED_CODE || e.message === PASSWORD_CHANGE_REQUIRED_MESSAGE;
}

/**
 * Whether a `connect_error` means the token itself was refused (expired,
 * invalid, revoked, missing). Transport-level failures carry a `type`
 * (e.g. 'TransportError') and are retried instead; middleware rejections
 * from the server's auth check don't.
 */
export function isAuthConnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; type?: unknown; data?: { code?: unknown } };
  if (typeof e.type === 'string') return false;
  const code = typeof e.data?.code === 'string' ? e.data.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (code === GUEST_PASS_ENDED_CODE) return true;
  return /token|unauthori[sz]ed|revoked|expired|authenticat/i.test(`${code} ${message}`);
}

/** Exponential backoff for manual reconnects: 1s, 2s, 4s … capped at 30s. */
export function backoffDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
}

/**
 * Which room's state pushes we accept. While a room is active (joined,
 * created or resumed) only that room's state counts. With no active room,
 * anything except the room we just left counts — a late push from the old
 * room must not leak into the lobby or the next room.
 */
export function shouldAcceptState(
  stateRoomCode: string,
  activeRoomCode: string | null,
  departedRoomCode: string | null,
): boolean {
  const code = stateRoomCode.toUpperCase();
  if (activeRoomCode) return code === activeRoomCode.toUpperCase();
  return !departedRoomCode || code !== departedRoomCode.toUpperCase();
}

/** Server clock minus local clock, measured when a state push arrives; null when the server doesn't send `serverNow`. */
export function clockOffsetMs(serverNow: unknown, localNow: number): number | null {
  return typeof serverNow === 'number' && Number.isFinite(serverNow) ? serverNow - localNow : null;
}

/**
 * Milliseconds left on a turn, clamped to [0, maxMs]. With a known clock
 * offset the deadline is compared against the server's clock; without one,
 * against the local clock (old server — the clamp still stops a clock
 * running behind from showing more than a full turn).
 */
export function turnRemainingMs(turnEndsAt: number, localNow: number, offsetMs: number | null, maxMs: number): number {
  const serverNow = localNow + (offsetMs ?? 0);
  return Math.min(Math.max(turnEndsAt - serverNow, 0), maxMs);
}

function randomUuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  // randomUUID needs a secure context; LAN play over plain http doesn't have one.
  if (c && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID();
    } catch {
      /* fall through */
    }
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** localStorage, or null where the browser blocks it. */
export function safeLocalStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * Stable per-browser id sent in the socket handshake, so the server can tell
 * "same device reconnecting" (silent takeover) from "another device". Made
 * once and kept in localStorage; if storage is unavailable, a fresh id per
 * page load is the best we can do. The guest pass request sends it too, so
 * the server can keep a guest the host kicked from coming back on a new pass.
 */
export function getOrCreateDeviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null): string {
  try {
    const existing = storage?.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
  } catch {
    /* storage blocked */
  }
  const id = randomUuid();
  try {
    storage?.setItem(DEVICE_ID_KEY, id);
  } catch {
    /* storage blocked */
  }
  return id;
}

/**
 * Why the server took this account out of a party (`party:removed`'s
 * `reason`). 'gone' is the client's own: after a reconnect the server said we
 * no longer have a seat in the room on screen (`party:rejoin`): it closed,
 * our seat was freed or we were kicked while offline, or it did not survive a
 * restart.
 */
export type RemovalReason = 'restart' | 'ended' | 'timeout' | 'kicked' | 'closed' | 'gone';

const REMOVAL_REASONS: readonly string[] = ['restart', 'ended', 'timeout', 'kicked', 'closed', 'gone'];

/** The reason, if it's one this client knows; anything else is shown as a plain "no longer in that party". */
export function toRemovalReason(reason: unknown): RemovalReason | null {
  return typeof reason === 'string' && REMOVAL_REASONS.includes(reason) ? (reason as RemovalReason) : null;
}

export function removalMessage(reason: string | undefined): string {
  switch (reason) {
    case 'restart':
      return 'Removed: the game restarted.';
    case 'ended':
      return 'Removed: the host ended the game.';
    case 'timeout':
      return 'Removed: you timed out.';
    case 'kicked':
      return 'Removed: the host removed you from the party.';
    case 'closed':
      return 'Removed: the party was closed.';
    case 'gone':
      return 'You are no longer in that room.';
    default:
      return 'You are no longer in that party.';
  }
}
