import type { BoardSize } from '../types';

/** The classic 5x5 board: the default size, and the only one daily challenges use. */
export const GRID_SIZE = 5;
export const NUMBERS_MIN = 1;
/** 5x5 values. Code that can meet a 6x6 board reads `boardSpec(size)` instead. */
export const NUMBERS_MAX = 25;
export const LINES_TO_WIN = 5;

/** The biggest board (6x6): bounds for anything sized before the board is known. */
export const MAX_BOARD_SIZE: BoardSize = 6;

/**
 * One board size's rules. Numbers run 1..size², a line is a row, a column
 * or one of the two diagonals, and `size` completed lines win:
 * 5x5 is 1-25, 12 lines, 5 to win; 6x6 is 1-36, 14 lines, 6 to win.
 */
export interface BoardSpec {
  size: BoardSize;
  cells: number;
  /** The highest number on the board (the lowest is NUMBERS_MIN). */
  max: number;
  /** How many lines the board has: size rows + size columns + 2 diagonals. */
  lines: number;
  linesToWin: number;
}

export function boardSpec(size: BoardSize): BoardSpec {
  const cells = size * size;
  return { size, cells, max: cells, lines: 2 * size + 2, linesToWin: size };
}

export function isBoardSize(value: unknown): value is BoardSize {
  return value === 5 || value === 6;
}

/** A room's board size: settings written before 6x6 existed (or a 5x5 room, which leaves it out) mean 5. */
export function boardSizeOf(settings: { boardSize?: BoardSize } | null | undefined): BoardSize {
  return settings?.boardSize === 6 ? 6 : 5;
}

/** The size a layout of `cells` cells belongs to, or null for any other length. */
export function boardSizeOfCells(cells: number): BoardSize | null {
  return cells === 25 ? 5 : cells === 36 ? 6 : null;
}

const LINES_BY_SIZE = new Map<BoardSize, readonly (readonly number[])[]>();

/** Every line as cell indexes (row-major): the rows, then the columns, then the two diagonals. */
export function boardLines(size: BoardSize): readonly (readonly number[])[] {
  let lines = LINES_BY_SIZE.get(size);
  if (!lines) {
    const idx = Array.from({ length: size }, (_, i) => i);
    lines = [
      ...idx.map((r) => idx.map((c) => r * size + c)),
      ...idx.map((c) => idx.map((r) => r * size + c)),
      idx.map((i) => i * size + i),
      idx.map((i) => i * size + (size - 1 - i)),
    ];
    LINES_BY_SIZE.set(size, lines);
  }
  return lines;
}

/** Each number 1..max exactly once, in a board of exactly `size`² cells. */
export function isFullBoard(layout: readonly (number | null)[], size: BoardSize): layout is readonly number[] {
  const { cells, max } = boardSpec(size);
  if (!Array.isArray(layout) || layout.length !== cells) return false;
  const seen = new Set<number>();
  for (const n of layout) {
    if (!Number.isInteger(n) || (n as number) < NUMBERS_MIN || (n as number) > max || seen.has(n as number)) return false;
    seen.add(n as number);
  }
  return true;
}

/**
 * Fisher-Yates shuffle. Single source of truth for "pick a random ordering" —
 * used both by the setup-phase Randomize button and by the disconnect
 * auto-call fallback, so there is exactly one randomization implementation.
 */
export function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function randomFullLayout(size: BoardSize = GRID_SIZE): number[] {
  const numbers = Array.from({ length: boardSpec(size).max - NUMBERS_MIN + 1 }, (_, i) => i + NUMBERS_MIN);
  return shuffle(numbers);
}

/** Picks one random number from whatever hasn't been called yet, of 1..`max` (25 on a 5x5 board, 36 on a 6x6). */
export function pickRandomRemaining(calledNumbers: number[], max = NUMBERS_MAX): number | null {
  const called = new Set(calledNumbers);
  const remaining: number[] = [];
  for (let n = NUMBERS_MIN; n <= max; n++) {
    if (!called.has(n)) {
      remaining.push(n);
    }
  }
  if (remaining.length === 0) {
    return null;
  }
  return shuffle(remaining)[0];
}

/**
 * layout is a flat row-major array: 25 cells for a 5x5 board, 36 for a
 * 6x6 one (index = row * size + col; the length says which). Returns how
 * many of its lines (rows, columns and the two diagonals: 12 on a 5x5
 * board, 14 on a 6x6) are fully marked given the set of called numbers.
 * Any other length is read as 5x5.
 */
export function countCompletedLines(layout: readonly (number | null)[], calledNumbers: readonly number[]): number {
  const called = new Set(calledNumbers);
  const marked = (cell: number) => {
    const n = layout[cell];
    return n !== null && n !== undefined && called.has(n);
  };
  let lines = 0;
  for (const line of boardLines(boardSizeOfCells(layout.length) ?? GRID_SIZE)) if (line.every(marked)) lines++;
  return lines;
}

/** Lines that win on this layout's board: 5 on a 5x5 board, 6 on a 6x6. */
export function linesToWinFor(layout: readonly (number | null)[]): number {
  return boardSpec(boardSizeOfCells(layout.length) ?? GRID_SIZE).linesToWin;
}

export function hasWon(layout: readonly (number | null)[], calledNumbers: readonly number[]): boolean {
  return countCompletedLines(layout, calledNumbers) >= linesToWinFor(layout);
}
