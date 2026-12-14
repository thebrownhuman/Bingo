import { gameEngine, isBotSeat, isGuestSeat, setGodModeCheck, setGodSuggestProvider } from '../game/game.engine';
import { isGuestId } from '../guest/guest.identity';
import { userStore } from '../db/userStore';
import { partyStore } from '../party/party.store';
import { AckFn } from '../session/session.guard';
import { PartyState, PlayerState } from '../types';
import { TokenBucket } from '../socket/rateLimiter';
import { suggestionFor } from './godSuggest';

/**
 * The swap power ("God mode"): its holder may swap two numbers on their own
 * board during a game. It is a secret, so:
 *  - who holds it and whether it is on go only to the holder, in their own
 *    `state` (`yourGodMode`, see gameEngine.toPublicState), never in shared
 *    state, snapshots, history or logs;
 *  - a swap sends nothing to anyone but the holder, and the public
 *    `linesCompleted` (what other players, bots and hints see) waits for the
 *    next call (see swapOwnCells);
 *  - a swap never ends the game: a board it completes wins on the next call,
 *    with that call's co-winners, so every game ends on a call;
 *  - the holder's own state lists their swaps this game (`yourSwapLog`).
 *
 * Holders: admin-tier accounts, and player accounts an admin granted it to
 * (POST /api/admin/users/god-mode). Read from the store on every event, so a
 * revoke counts mid-game. Never guests or bots.
 *
 *   emit `party:godMode` `{ roomCode, on }`  ack `{ ok: true, on }` | `{ ok: false, error }`
 *   emit `party:swap` `{ roomCode, a, b }`   ack `{ ok: true }` | `{ ok: false, error }`
 *   emit `party:godSuggest` `{ roomCode, on }` ack `{ ok: true, on }` | `{ ok: false, error }`
 *
 * Suggestions (`party:godSuggest`) are a second switch, independent of the
 * swap one: while on, the holder's own state carries `yourSuggestion`, the
 * number to call and the numbers not to, worked out with every board known
 * (see godSuggest.ts). Same checks and secrecy as the swap; off in every new
 * game and after a revoke; toggles share the SWAP_BURST / SWAP_PER_SEC rate.
 *
 * Both need a game in progress with the caller seated and not quit; a swap
 * also needs it switched on for this game (it starts off in every game),
 * two different cell indices 0-24, and stays within SWAP_BURST in a row,
 * then SWAP_PER_SEC a second.
 */

// Who holds the power is read fresh from the store each time, so a revoke
// takes effect mid-game.
setGodModeCheck((userId) => userStore.hasGodMode(userId));
setGodSuggestProvider(suggestionFor);

export const SWAP_BURST = 4;
export const SWAP_PER_SEC = 4;

/** Anyone without the power hears only this, whatever the reason. */
export const GOD_MODE_DENIED_ERROR = 'Not allowed.';
export const GOD_MODE_NO_GAME_ERROR = 'There is no game in progress.';
export const GOD_MODE_OFF_ERROR = 'Switch it on first.';
export const GOD_MODE_BAD_TOGGLE_ERROR = 'Say on or off.';
export const SWAP_CELLS_ERROR = 'Pick two different cells.';
export const SWAP_RATE_ERROR = 'Too fast. Wait a moment.';

/** A cell of the holder's own board: 0-24 on 5x5, 0-35 on 6x6. */
function isCellIndex(value: unknown, cells: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < cells;
}

/** Buckets idle this long are full again, so they can be forgotten. */
const IDLE_FORGET_MS = Math.ceil((SWAP_BURST / SWAP_PER_SEC) * 1_000);
/** Sweep idle buckets once the map holds this many players. */
const SWEEP_AT = 500;

/** Per-account swap buckets, keyed by user id so a reconnect doesn't refill them. */
export class SwapLimiter {
  private readonly buckets = new Map<string, { bucket: TokenBucket; lastAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  tryTake(userId: string): boolean {
    const at = this.now();
    let entry = this.buckets.get(userId);
    if (!entry) {
      if (this.buckets.size >= SWEEP_AT) this.sweep(at);
      entry = { bucket: new TokenBucket(SWAP_BURST, SWAP_PER_SEC, this.now), lastAt: at };
      this.buckets.set(userId, entry);
    }
    entry.lastAt = at;
    return entry.bucket.tryTake();
  }

  clear(): void {
    this.buckets.clear();
  }

  private sweep(at: number): void {
    for (const [userId, entry] of this.buckets) {
      if (at - entry.lastAt >= IDLE_FORGET_MS) this.buckets.delete(userId);
    }
  }
}

export const swapLimiter = new SwapLimiter();
/** Suggestion toggles get their own buckets, at the swap rate: each one recomputes. */
export const suggestToggleLimiter = new SwapLimiter();

type Seated = { ok: true; party: PartyState; seat: PlayerState } | { ok: false; error: string };

/**
 * The checks both events share. Refusals that would tell a non-holder
 * anything (no power, guest, no seat) all give GOD_MODE_DENIED_ERROR.
 */
export function holderSeat(userId: string, isGuestSocket: boolean, roomCode: unknown): Seated {
  if (isGuestSocket || isGuestId(userId) || !userStore.hasGodMode(userId)) return { ok: false, error: GOD_MODE_DENIED_ERROR };
  const party = partyStore.get(roomCode);
  const seat = party?.players.get(userId);
  if (!party || !seat || isGuestSeat(seat) || isBotSeat(seat)) return { ok: false, error: GOD_MODE_DENIED_ERROR };
  if (party.status !== 'in_progress' || seat.quit) return { ok: false, error: GOD_MODE_NO_GAME_ERROR };
  return { ok: true, party, seat };
}

/**
 * After an admin grants or revokes the power: a revoke switches it (and
 * suggestions) off in every room the player sits in (so a re-grant mid-game starts off, like every
 * game does), and each game in progress they are still playing gets a fresh
 * state sent to them alone through `sendOwnState`. Nobody else hears anything.
 */
export function refreshGodModeGrant(userId: string, on: boolean, sendOwnState: (party: PartyState) => void): void {
  if (isGuestId(userId)) return;
  for (const party of partyStore.all()) {
    const seat = party.players.get(userId);
    if (!seat || isGuestSeat(seat) || isBotSeat(seat)) continue;
    if (!on) {
      delete seat.godModeOn;
      delete seat.godSuggestOn;
    }
    if (party.status === 'in_progress' && !seat.quit) sendOwnState(party);
  }
}

export interface GodModeContext {
  /** The connection's `onActiveSession`: active-session check, payload sanitising, per-socket event limit. */
  onActiveSession: (event: string, handler: (payload: any, ack: AckFn) => void) => void;
  userId: string;
  /** This socket signed in with a guest pass. */
  isGuest: boolean;
  /** Sends `state` to this account's own sockets in the room, and nobody else. */
  sendOwnState: (party: PartyState) => void;
}

/** Wires `party:godMode`, `party:swap` and `party:godSuggest` for one connection. */
export function registerGodModeHandlers({ onActiveSession, userId, isGuest, sendOwnState }: GodModeContext): void {
  onActiveSession('party:godMode', (payload: { roomCode?: unknown; on?: unknown }, ack) => {
    const seated = holderSeat(userId, isGuest, payload.roomCode);
    if (!seated.ok) {
      ack({ ok: false, error: seated.error });
      return;
    }
    if (typeof payload.on !== 'boolean') {
      ack({ ok: false, error: GOD_MODE_BAD_TOGGLE_ERROR });
      return;
    }
    if (payload.on) seated.seat.godModeOn = true;
    else delete seated.seat.godModeOn;
    ack({ ok: true, on: payload.on });
    sendOwnState(seated.party);
  });

  onActiveSession('party:swap', (payload: { roomCode?: unknown; a?: unknown; b?: unknown }, ack) => {
    const seated = holderSeat(userId, isGuest, payload.roomCode);
    if (!seated.ok) {
      ack({ ok: false, error: seated.error });
      return;
    }
    if (seated.seat.godModeOn !== true) {
      ack({ ok: false, error: GOD_MODE_OFF_ERROR });
      return;
    }
    const cells = seated.seat.layout.length;
    if (!isCellIndex(payload.a, cells) || !isCellIndex(payload.b, cells) || payload.a === payload.b) {
      ack({ ok: false, error: SWAP_CELLS_ERROR });
      return;
    }
    if (!swapLimiter.tryTake(userId)) {
      ack({ ok: false, error: SWAP_RATE_ERROR });
      return;
    }
    gameEngine.swapOwnCells(seated.party, userId, payload.a, payload.b);
    ack({ ok: true });
    // The holder's alone, win or not: the game is judged on the next call.
    sendOwnState(seated.party);
  });

  onActiveSession('party:godSuggest', (payload: { roomCode?: unknown; on?: unknown }, ack) => {
    const seated = holderSeat(userId, isGuest, payload.roomCode);
    if (!seated.ok) {
      ack({ ok: false, error: seated.error });
      return;
    }
    if (typeof payload.on !== 'boolean') {
      ack({ ok: false, error: GOD_MODE_BAD_TOGGLE_ERROR });
      return;
    }
    if (!suggestToggleLimiter.tryTake(userId)) {
      ack({ ok: false, error: SWAP_RATE_ERROR });
      return;
    }
    if (payload.on) seated.seat.godSuggestOn = true;
    else delete seated.seat.godSuggestOn;
    ack({ ok: true, on: payload.on });
    sendOwnState(seated.party);
  });
}
