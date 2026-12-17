/**
 * Fair hints: the number a player could call next, worked out only from
 * what that player can see. Pure functions, no engine imports, no I/O.
 *
 * Fairness holds by construction: `HintView` is the whole input, and it has
 * room for the holder's own board, the call log, each player's public line
 * count and team, and, in a teams game, the holder's teammates' boards as
 * the holder sees them on screen (as of the last call), nothing else. No
 * opponent's board can reach this code (an object literal with an extra
 * field does not type-check, and `hintViewOf` in hints.ts copies only these
 * fields).
 *
 * In a teams game the pick is team-aware like the bot: a number that
 * finishes a teammate's board wins for the team, and a teammate is no
 * threat. In a Blind teams game the counts are what the holder sees (their
 * own and their teammates'), as on screen.
 *
 * The pick is the `lethal` bot's (bot/bot.lethal.ts), the strongest fair
 * caller we have: it reads exactly the same public view, samples opponent
 * boards consistent with their calls and line counts, plays the endgame
 * exactly, and was measured against the god-mode oracle (see the notes at
 * the top of bot.lethal.ts). Its randomness comes from a seed hashed from
 * the view, so the same public position always gets the same hint.
 *
 * The reason is a short phrase about the holder's own board only.
 *
 * Patterns: the room's pattern is public (`pattern`), and the bot plays it
 * (see bot.lethal.ts); the reason then speaks of pattern cells.
 */
import { boardLines, boardSizeOfCells, boardSpec, isFullBoard } from '../game/board.util';
import { winRule } from '../game/win.pattern';
import { BotView, CallEntry, chooseCall, uncalledNumbers } from '../bot/bot.strategy';
import { seededRng } from '../bot/bot.rng';
import type { PublicPlayer, TeamId, TeammateBoard, WinPattern } from '../types';

/** Everything a hint may depend on. */
export interface HintView {
  readonly holderId: string;
  /** The holder's own board: cell index (0-24, row-major) -> number. */
  readonly layout: readonly (number | null)[];
  /** Every call so far, oldest first. */
  readonly calls: readonly CallEntry[];
  /** Every seat's public line count, holder included, its team in a teams game, and its public bot badge (so the hint models a bot's known board style). */
  readonly players: readonly (Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'> & { readonly team?: TeamId | null; readonly bot?: PublicPlayer['bot'] })[];
  /** Teams only: the holder's teammates' boards, as on the holder's screen (as of the last call). */
  readonly teammates?: readonly Readonly<TeammateBoard>[];
  /** The room's pattern (public, in the settings); missing means Classic. */
  readonly pattern?: WinPattern;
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
  for (const p of view.players) add(`${p.userId}:${p.linesCompleted}:${p.quit ? 1 : 0}${p.team ? `:${p.team}` : ''}`);
  // Outside teams nothing is added, so those seeds (and hints) are as before.
  for (const t of view.teammates ?? []) add(`${t.userId}=${t.layout.join(',')}`);
  // Likewise a Classic room adds nothing.
  if (view.pattern && view.pattern !== 'classic') add(`pattern=${view.pattern}`);
  return h >>> 0;
}

/** The board's size when it is a full 5x5 or 6x6 board (each number once), else null. */
function fullBoardSize(layout: readonly (number | null)[]): 5 | 6 | null {
  const size = boardSizeOfCells(layout.length);
  return size !== null && isFullBoard(layout, size) ? size : null;
}

/**
 * The hint for this view, or null when there is nothing to suggest (no
 * number left, or the board is not filled in). Never a called number.
 */
export function fairHint(view: HintView, opts: HintOptions = {}): Hint | null {
  const size = fullBoardSize(view.layout);
  if (size === null) return null;
  const calledNumbers = view.calls.map((c) => c.number);
  const left = uncalledNumbers(calledNumbers, size);
  if (left.length === 0) return null;
  const botView: BotView = {
    yourLayout: view.layout as readonly number[],
    calledNumbers,
    calls: view.calls,
    players: view.players,
    ...(view.teammates ? { yourTeammates: view.teammates } : {}),
    ...(view.pattern && view.pattern !== 'classic' ? { settings: { pattern: view.pattern } } : {}),
  };
  const pick = chooseCall(botView, view.holderId, 'lethal', seededRng(hintSeed(view)), {
    budgetMs: opts.budgetMs ?? HINT_BUDGET_MS,
    maxSamples: opts.maxSamples,
  });
  // The bot only ever returns an uncalled number; this is the promise made to players, so check it.
  const number = left.includes(pick) ? pick : left[0];
  return { number, reason: hintReason(view.layout, calledNumbers, number, view.pattern) };
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th'];

/**
 * What calling `number` does for the holder's own board, in a few words:
 * "wins the game", "completes your 3rd line", "completes 2 lines at once",
 * "gets 2 lines to 4 marks", "gets a line to 3 marks", "starts 2 new lines".
 * In a pattern game: "wins the game", "marks a pattern cell (3 of 4)", or,
 * off the pattern, "keeps your options open".
 */
export function hintReason(layout: readonly (number | null)[], called: readonly number[], number: number, pattern: WinPattern = 'classic'): string {
  const cell = layout.indexOf(number);
  const size = boardSizeOfCells(layout.length);
  if (cell < 0 || size === null) return 'keeps your options open';
  if (pattern !== 'classic') {
    const cells = winRule(size, pattern).lines.map((line) => line[0]);
    if (!cells.includes(cell)) return 'keeps your options open';
    const calledSet = new Set(called);
    const have = cells.filter((c) => c === cell || calledSet.has(layout[c] as number)).length;
    return have >= cells.length ? 'wins the game' : `marks a pattern cell (${have} of ${cells.length})`;
  }
  const LINES = boardLines(size);
  const LINES_TO_WIN = boardSpec(size).linesToWin;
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
