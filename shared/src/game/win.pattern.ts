/**
 * Patterns: the shape that wins a game. The host picks one in setup
 * (`settings.pattern`, left out for Classic, the default).
 *
 * - classic: today's rule, `size` complete lines (rows, columns, diagonals).
 * - corners: the four corner cells.
 * - x:       both diagonals (9 cells on 5x5, 12 on 6x6, which has no centre).
 * - plus:    the middle row and middle column (9 cells on 5x5). A 6x6 board
 *            has no single middle, so it uses the two middle rows and the two
 *            middle columns (20 cells): a thick plus, still symmetric.
 * - frame:   the outer ring (16 cells on 5x5, 20 on 6x6).
 *
 * There is no full house: every board holds the same numbers, so the last
 * call would complete them all at once and everyone would always win.
 *
 * A pattern game is won when every cell of the pattern is marked. Its
 * progress is the pattern cells marked ("3 of 4"), shown where Classic shows
 * lines ("3 of 5").
 *
 * The one trick that makes every line-based piece of code play patterns too
 * (the engine's count, the bots, hints, God mode's search): a pattern's
 * "lines" are its cells, one cell each, and the lines to win are all of
 * them. Then "completed lines" is exactly the progress above, and "a line
 * set that wins" is the pattern itself. See `winRule`.
 *
 * Pure: no I/O.
 */
import type { BoardSize, RoomSettings, WinPattern } from '../types';
import { WIN_PATTERNS } from '../types';
import { boardLines, boardSizeOfCells, boardSpec } from './board.util';

export function isWinPattern(value: unknown): value is WinPattern {
  return WIN_PATTERNS.includes(value as WinPattern);
}

/** A room's pattern: settings without one (every room before patterns, and any Classic room) mean Classic. */
export function patternOf(settings: { pattern?: WinPattern } | null | undefined): WinPattern {
  return isWinPattern(settings?.pattern) ? (settings as { pattern: WinPattern }).pattern : 'classic';
}

/** A room plays something other than Classic. */
export function isPatternGame(settings: { pattern?: WinPattern } | null | undefined): boolean {
  return patternOf(settings) !== 'classic';
}

const CELLS = new Map<string, readonly number[]>();

/**
 * The pattern's cells (row-major indexes, ascending) on a board of `size`,
 * or every cell of the classic lines' board for 'classic' (not a shape: use
 * `winRule` for the rule itself).
 */
export function patternCells(pattern: WinPattern, size: BoardSize): readonly number[] {
  const key = `${pattern}:${size}`;
  let cells = CELLS.get(key);
  if (cells) return cells;
  const last = size - 1;
  const all = Array.from({ length: size * size }, (_, i) => i);
  const row = (i: number) => Math.floor(i / size);
  const col = (i: number) => i % size;
  // The middle rows/columns: one on an odd board, the two central ones on an even board.
  const mids = size % 2 === 1 ? [last / 2] : [size / 2 - 1, size / 2];
  const pick: Record<WinPattern, (i: number) => boolean> = {
    classic: () => true,
    corners: (i) => (row(i) === 0 || row(i) === last) && (col(i) === 0 || col(i) === last),
    x: (i) => row(i) === col(i) || row(i) + col(i) === last,
    plus: (i) => mids.includes(row(i)) || mids.includes(col(i)),
    frame: (i) => row(i) === 0 || row(i) === last || col(i) === 0 || col(i) === last,
  };
  cells = all.filter(pick[pattern]);
  CELLS.set(key, cells);
  return cells;
}

/**
 * What wins on one board: `lines` (cell lists) of which `need` must be
 * complete. Classic: the board's rows, columns and diagonals, `size` of
 * them. A pattern: one single-cell line per pattern cell, all of them.
 */
export interface WinRule {
  size: BoardSize;
  pattern: WinPattern;
  lines: readonly (readonly number[])[];
  need: number;
}

const RULES = new Map<string, WinRule>();

export function winRule(size: BoardSize, pattern: WinPattern = 'classic'): WinRule {
  const key = `${pattern}:${size}`;
  let rule = RULES.get(key);
  if (!rule) {
    rule =
      pattern === 'classic'
        ? { size, pattern, lines: boardLines(size), need: boardSpec(size).linesToWin }
        : (() => {
            const cells = patternCells(pattern, size);
            return { size, pattern, lines: cells.map((c) => [c]), need: cells.length };
          })();
    RULES.set(key, rule);
  }
  return rule;
}

/** The rule for a layout's board (its length says the size) in a room playing `pattern`. */
export function winRuleOf(layout: readonly (number | null)[], pattern: WinPattern = 'classic'): WinRule {
  return winRule(boardSizeOfCells(layout.length) ?? 5, pattern);
}

/** Progress on a board: completed lines (Classic) or pattern cells marked. */
export function progressOn(layout: readonly (number | null)[], calledNumbers: readonly number[], pattern: WinPattern = 'classic'): number {
  const called = new Set(calledNumbers);
  const marked = (cell: number) => {
    const n = layout[cell];
    return n !== null && n !== undefined && called.has(n);
  };
  let done = 0;
  for (const line of winRuleOf(layout, pattern).lines) if (line.every(marked)) done++;
  return done;
}

/** What progress wins: 5 lines (6 on 6x6) in Classic, every pattern cell otherwise. */
export function goalOf(size: BoardSize, pattern: WinPattern = 'classic'): number {
  return winRule(size, pattern).need;
}

/** The board is complete under the room's pattern. */
export function hasWonPattern(layout: readonly (number | null)[], calledNumbers: readonly number[], pattern: WinPattern = 'classic'): boolean {
  return progressOn(layout, calledNumbers, pattern) >= winRuleOf(layout, pattern).need;
}

/** English names, for notices and server text ("Ava set the pattern to Four corners."). */
export const PATTERN_NAMES: Readonly<Record<WinPattern, string>> = {
  classic: 'Classic',
  corners: 'Four corners',
  x: 'X',
  plus: 'Plus',
  frame: 'Frame',
};

/** The settings' pattern in stored form: Classic is left out. */
export function storedPattern(pattern: WinPattern): Pick<RoomSettings, 'pattern'> {
  return pattern === 'classic' ? {} : { pattern };
}
