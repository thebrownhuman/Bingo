/**
 * Fair hints: the number a player could call next, worked out only from
 * what that player can see. Pure functions, no engine imports, no I/O.
 *
 * Fairness holds by construction: `HintView` is the whole input, and it has
 * room for the holder's own board, the call log and each player's public
 * line count, nothing else. No other board can reach this code (an object
 * literal with an extra field does not type-check, and `hintViewOf` in
 * hints.ts copies only these fields).
 *
 * The pick is the `lethal` bot's (bot/bot.lethal.ts), the strongest fair
 * caller we have: it reads exactly the same public view, samples opponent
 * boards consistent with their calls and line counts, plays the endgame
 * exactly, and was measured against the god-mode oracle (see the notes at
 * the top of bot.lethal.ts). Its randomness comes from a seed hashed from
 * the view, so the same public position always gets the same hint.
 *
 * The reason is a short phrase about the holder's own board only.
 */
import { LINES_TO_WIN, NUMBERS_MAX } from '../game/board.util';
import { BotView, CallEntry, chooseCall, uncalledNumbers } from '../bot/bot.strategy';
import { seededRng } from '../bot/bot.rng';
import type { PublicPlayer } from '../types';

/** Everything a hint may depend on. */
export interface HintView {
  readonly holderId: string;
  /** The holder's own board: cell index (0-24, row-major) -> number. */
  readonly layout: readonly (number | null)[];
  /** Every call so far, oldest first. */
  readonly calls: readonly CallEntry[];
  /** Every seat's public line count, holder included. */
  readonly players: readonly Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'>[];
}

export interface Hint {
  number: number;
  reason: string;
}

export interface HintOptions {
  /** Wall-clock budget for the lethal bot's opponent sampling. Infinity (with `maxSamples`) makes the hint depend on the view alone. */
  budgetMs?: number;
  /** Cap on sampled boards per opponent. */
  maxSamples?: number;
}

/**
 * A safety cap only: the bot's sample cap ends a hint first (a few ms, under
 * 20 ms with 8 players), so in practice the hint depends on the view alone.
 */
export const HINT_BUDGET_MS = 250;

const SIZE = 5;
const CELLS = SIZE * SIZE;

/** The 12 lines as cell lists: 5 rows, 5 columns, 2 diagonals. */
const LINES: readonly (readonly number[])[] = (() => {
  const idx = [0, 1, 2, 3, 4];
  return [
    ...idx.map((r) => idx.map((c) => r * SIZE + c)),
    ...idx.map((c) => idx.map((r) => r * SIZE + c)),
    idx.map((i) => i * SIZE + i),
    idx.map((i) => i * SIZE + (SIZE - 1 - i)),
  ];
})();

/** FNV-1a over the view, so equal public views get equal seeds. */
export function hintSeed(view: HintView): number {
  let h = 0x811c9dc5;
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0xff;
    h = Math.imul(h, 0x01000193);
  };
  add(view.holderId);
  add(view.layout.join(','));
  for (const c of view.calls) add(`${c.number}:${c.byUserId}`);
  for (const p of view.players) add(`${p.userId}:${p.linesCompleted}:${p.quit ? 1 : 0}`);
  return h >>> 0;
}

function isFullBoard(layout: readonly (number | null)[]): layout is readonly number[] {
  if (layout.length !== CELLS) return false;
  const seen = new Set<number>();
  for (const n of layout) {
    if (n === null || !Number.isInteger(n) || n < 1 || n > NUMBERS_MAX || seen.has(n)) return false;
    seen.add(n);
  }
  return true;
}

/**
 * The hint for this view, or null when there is nothing to suggest (no
 * number left, or the board is not filled in). Never a called number.
 */
export function fairHint(view: HintView, opts: HintOptions = {}): Hint | null {
  if (!isFullBoard(view.layout)) return null;
  const calledNumbers = view.calls.map((c) => c.number);
  const left = uncalledNumbers(calledNumbers);
  if (left.length === 0) return null;
  const botView: BotView = { yourLayout: view.layout, calledNumbers, calls: view.calls, players: view.players };
  const pick = chooseCall(botView, view.holderId, 'lethal', seededRng(hintSeed(view)), {
    budgetMs: opts.budgetMs ?? HINT_BUDGET_MS,
    maxSamples: opts.maxSamples,
  });
  // The bot only ever returns an uncalled number; this is the promise made to players, so check it.
  const number = left.includes(pick) ? pick : left[0];
  return { number, reason: hintReason(view.layout, calledNumbers, number) };
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];

/**
 * What calling `number` does for the holder's own board, in a few words:
 * "wins the game", "completes your 3rd line", "completes 2 lines at once",
 * "gets 2 lines to 4 marks", "gets a line to 3 marks", "starts 2 new lines".
 */
export function hintReason(layout: readonly (number | null)[], called: readonly number[], number: number): string {
  const cell = layout.indexOf(number);
  if (cell < 0) return 'keeps your options open';
  const calledSet = new Set(called);
  const marked = (c: number) => c === cell || calledSet.has(layout[c] as number);
  const wasMarked = (c: number) => calledSet.has(layout[c] as number);
  const before = LINES.filter((line) => line.every(wasMarked)).length;
  const after = LINES.filter((line) => line.every(marked)).length;
  if (after >= LINES_TO_WIN) return 'wins the game';
  const gain = after - before;
  if (gain >= 2) return `completes ${gain} lines at once`;
  if (gain === 1) return `completes your ${ORDINALS[after - 1] ?? `${after}th`} line`;
  // Lines through the cell, none complete yet: how far the best of them gets.
  const counts = LINES.filter((line) => line.includes(cell)).map((line) => line.filter(marked).length);
  const best = Math.max(...counts);
  const ties = counts.filter((n) => n === best).length;
  if (best <= 1) return ties === 1 ? 'starts a new line' : `starts ${ties} new lines`;
  return ties === 1 ? `gets a line to ${best} marks` : `gets ${ties} lines to ${best} marks`;
}
