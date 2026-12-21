/**
 * `party:hint`: a fair hint on your own turn (see fairHint.ts for the pick).
 *
 *   emit `party:hint` `{ roomCode }`  ack `{ ok: true, number, reason, left }` | `{ ok: false, error }`
 *
 * - Only in a game in progress, only on your own turn, only for a person
 *   (bots never use hints), only when the room's hints are on.
 * - 'three' allows HINTS_PER_GAME per player per game; 'unlimited' has no
 *   cap (`left: null`). A hint is charged when it is given; asking again on
 *   the same turn gives the same one free.
 * - The answer goes to the asker's ack only. Their public `hintsUsed` goes
 *   up, and the room gets the new state, so everyone can see who used hints.
 * - Worked out on the worker pool (godmode/godSuggestPool.ts); if the pool
 *   fails, the same (deterministic) pick is made here.
 */
import { gameEngine, isBotSeat } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { hintsLeft, hintsSettingOf } from '../party/room.settings';
import { linesSeenBy } from '../party/blind';
import { isPatternGame, patternOf } from '../game/win.pattern';
import { teammateBoards } from '../party/teams';
import { AckFn } from '../session/session.guard';
import { PartyState, PlayerState } from '../types';
import { SwapLimiter } from '../godmode/godMode';
import { workerPool } from '../godmode/godSuggest';
import { HintRunner, StaleJob } from '../godmode/godSuggestPool';
import { Hint, HintView, fairHint } from './fairHint';

export const HINT_NO_GAME_ERROR = 'There is no game in progress.';
export const HINT_OFF_ERROR = 'Hints are off in this game.';
export const HINT_NOT_YOUR_TURN_ERROR = 'You can ask for a hint on your own turn.';
export const HINT_NONE_LEFT_ERROR = 'No hints left this game.';
export const HINT_RATE_ERROR = 'Too many hint requests. Slow down.';
export const HINT_TURN_PASSED_ERROR = 'Your turn ended before the hint was ready.';
export const HINT_NONE_ERROR = 'No hint for this turn.';

/** Per-account buckets, at the swap rate: a hint is cheap, but each one runs a search. */
export const hintLimiter = new SwapLimiter();

let runner: HintRunner | null = null;

/** Replaces the worker pool's hint runner (tests); null goes back to the pool. */
export function setHintRunner(next: HintRunner | null): void {
  runner = next;
}

/**
 * The only way a hint sees a game: the asker's own board, the call log and
 * every seat's public line count; in a teams game also every seat's team
 * and the asker's teammates' boards, exactly as the asker's screen shows
 * them (`teammateBoards`: as of the last call). Nothing else is copied. The
 * counts are the stored ones, recomputed only on a call, so a God mode swap
 * since the last call never shows here (see gameEngine.swapOwnCells). In a
 * Blind game the counts the asker can't see are null, as on their screen
 * (party/blind.ts): with teams, their own and their teammates' show.
 */
export function hintViewOf(party: PartyState, userId: string): HintView {
  const seat = party.players.get(userId);
  const teams = party.teams === true;
  const teammates = teams ? teammateBoards(party, userId) : [];
  return {
    holderId: userId,
    layout: seat ? [...seat.layout] : [],
    calls: party.calls.map((c) => ({ number: c.number, byUserId: c.byUserId })),
    players: [...party.players.values()].map((p) => ({
      userId: p.userId,
      linesCompleted: linesSeenBy(party, userId, p),
      quit: p.quit,
      bot: p.bot,
      ...(teams ? { team: p.team ?? null } : {}),
    })),
    ...(teammates.length > 0 ? { teammates: teammates.map((t) => ({ userId: t.userId, layout: [...t.layout] })) } : {}),
    // The room's pattern is public (everyone sees it in the settings).
    ...(isPatternGame(party.settings) ? { pattern: patternOf(party.settings) } : {}),
  };
}

export interface HintAnswer {
  number: number;
  reason: string;
  /** Hints left this game after this one; null when unlimited. */
  left: number | null;
}

/** Why `userId` can't have a hint now, or null when they can. */
function refusal(party: PartyState | undefined, seat: PlayerState | undefined, userId: string): string | null {
  if (!party || !seat || party.status !== 'in_progress' || seat.quit || isBotSeat(seat)) return HINT_NO_GAME_ERROR;
  const setting = hintsSettingOf(party);
  if (setting === 'off') return HINT_OFF_ERROR;
  if (party.turnOrder[party.currentTurnIndex] !== userId) return HINT_NOT_YOUR_TURN_ERROR;
  const cached = seat.hintCache;
  if (cached && cached.calls === party.calls.length) return null;
  if (hintsLeft(setting, seat.hintsUsed ?? 0) === 0) return HINT_NONE_LEFT_ERROR;
  return null;
}

class HintRefused extends Error {}

/**
 * Gives `userId` their hint for this turn, charging one unless they already
 * had it. Rejects with the refusal message.
 */
export async function requestHint(roomCode: unknown, userId: string): Promise<HintAnswer> {
  const party = partyStore.get(roomCode);
  const seat = party?.players.get(userId);
  const refused = refusal(party, seat, userId);
  if (refused) throw new HintRefused(refused);
  const game = party!;
  const own = seat!;
  const cached = own.hintCache;
  if (cached && cached.calls === game.calls.length) return answer(game, own, cached);

  // The position this hint is for: the same game (its turn order is a new array every game), the same call count, still their turn.
  const order = game.turnOrder;
  const calls = game.calls.length;
  const current = () =>
    partyStore.get(roomCode) === game &&
    game.status === 'in_progress' &&
    game.turnOrder === order &&
    game.calls.length === calls &&
    game.players.get(userId) === own &&
    !own.quit &&
    game.turnOrder[game.currentTurnIndex] === userId;

  const view = hintViewOf(game, userId);
  let hint: Hint | null;
  try {
    hint = await (runner ?? workerPool().runHint)(view, {}, () => !current());
  } catch (err) {
    if (err instanceof StaleJob) throw new HintRefused(HINT_TURN_PASSED_ERROR);
    // Workers down: the same pick, here (it takes a few ms, like a bot's turn).
    hint = fairHint(view);
  }
  if (!current()) throw new HintRefused(HINT_TURN_PASSED_ERROR);
  if (!hint) throw new HintRefused(HINT_NONE_ERROR);
  // Another request for this turn may have finished first: that one was charged.
  const again = own.hintCache;
  if (again && again.calls === calls) return answer(game, own, again);
  const setting = hintsSettingOf(game);
  if (setting === 'off') throw new HintRefused(HINT_OFF_ERROR);
  if (hintsLeft(setting, own.hintsUsed ?? 0) === 0) throw new HintRefused(HINT_NONE_LEFT_ERROR);
  own.hintsUsed = (own.hintsUsed ?? 0) + 1;
  own.hintCache = { calls, number: hint.number, reason: hint.reason };
  // Everyone sees the new count (results show who used hints); only the asker sees the hint.
  gameEngine.publishStateChange(game);
  return answer(game, own, own.hintCache);
}

function answer(party: PartyState, seat: PlayerState, hint: { number: number; reason: string }): HintAnswer {
  return { number: hint.number, reason: hint.reason, left: hintsLeft(hintsSettingOf(party), seat.hintsUsed ?? 0) };
}

export interface HintContext {
  /** The connection's `onActiveSession`: active-session check, payload sanitising, per-socket event limit. */
  onActiveSession: (event: string, handler: (payload: any, ack: AckFn) => void) => void;
  userId: string;
}

/** Wires `party:hint` for one connection. */
export function registerHintHandlers({ onActiveSession, userId }: HintContext): void {
  onActiveSession('party:hint', (payload: { roomCode?: unknown }, ack) => {
    if (!hintLimiter.tryTake(userId)) {
      ack({ ok: false, error: HINT_RATE_ERROR });
      return;
    }
    requestHint(payload?.roomCode, userId).then(
      (hint) => ack({ ok: true, ...hint }),
      (err: unknown) => ack({ ok: false, error: err instanceof HintRefused ? err.message : HINT_NONE_ERROR })
    );
  });
}
