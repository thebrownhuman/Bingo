import { BoardLine, LINES_TO_WIN, allLines, boardSizeOfLayout, completedLines, linesToWinFor } from './game-rules';
import { PublicPlayer, WinPattern } from './models';
import { goalOf, patternCells, patternProgress } from './patterns';

/**
 * Pure helpers for the "edge of your seat" effects. They only read what the
 * player can already see: their own board, the called numbers and every
 * player's public line count. Nothing here looks at anyone else's board.
 */

/** Another player's public line count at which the room hears about it (5x5; one line short of `linesToWin` in general). */
export const RIVAL_LINES = LINES_TO_WIN - 1;
/** Your own turn's last seconds: the clock turns warm and ticks. */
export const WARM_SECONDS = 5;
/** The second of your turn that gets a haptic tick. */
export const HAPTIC_TICK_SECOND = 3;

export interface OneAway {
  /** The uncalled numbers on your board that would each give you BINGO. */
  numbers: number[];
  /** Cell indexes of every line that one of those numbers would finish (the glow). */
  cells: number[];
  /** Cell indexes of the missing numbers themselves. */
  keys: number[];
}

/**
 * Whether one more call would give you BINGO, from your own board only.
 * Null when it would not, when the board is not complete, or when you
 * already have the winning lines (a win is not "one away"). The board's
 * size (5x5 or 6x6) comes from its cell count.
 */
export function oneAway(
  layout: readonly (number | null)[],
  called: readonly number[],
  linesToWin = linesToWinFor(boardSizeOfLayout(layout)),
  pattern: WinPattern = 'classic',
): OneAway | null {
  if ((layout.length !== 25 && layout.length !== 36) || layout.some((n) => n === null || n === undefined)) return null;
  if (pattern !== 'classic') return patternOneAway(layout as number[], called, pattern);
  if (completedLines(layout, called).length >= linesToWin) return null;
  const calledSet = new Set(called);
  const numbers = (layout as number[])
    .filter((n) => !calledSet.has(n))
    .filter((n) => completedLines(layout, [...called, n]).length >= linesToWin)
    .sort((a, b) => a - b);
  if (!numbers.length) return null;

  const missing = new Set(numbers);
  const cells = new Set<number>();
  const keys: number[] = [];
  layout.forEach((n, i) => {
    if (n !== null && missing.has(n)) keys.push(i);
  });
  for (const line of allLines(boardSizeOfLayout(layout))) {
    const open = line.cells.filter((i) => !calledSet.has(layout[i] as number));
    if (open.length === 1 && missing.has(layout[open[0]] as number)) line.cells.forEach((i) => cells.add(i));
  }
  return { numbers, cells: [...cells].sort((a, b) => a - b), keys: keys.sort((a, b) => a - b) };
}

/** A pattern game: one away when exactly one pattern cell is left; the glow is the whole pattern. */
function patternOneAway(layout: readonly number[], called: readonly number[], pattern: WinPattern): OneAway | null {
  const size = boardSizeOfLayout(layout);
  const cells = patternCells(pattern, size);
  if (patternProgress(layout, called, pattern, size) !== goalOf(size, pattern) - 1) return null;
  const calledSet = new Set(called);
  const key = cells.find((c) => !calledSet.has(layout[c]));
  if (key === undefined) return null;
  return { numbers: [layout[key]], cells: [...cells], keys: [key] };
}

/** Lines in `next` that were not complete in `prev` (for the sparkle). */
export function newLines(prev: readonly BoardLine[], next: readonly BoardLine[]): BoardLine[] {
  const seen = new Set(prev.map(lineKey));
  return next.filter((l) => !seen.has(lineKey(l)));
}

function lineKey(line: BoardLine): string {
  return line.cells.join(',');
}

/** Other players still in the game who are one line short of winning, by their public line count. */
export function rivalsClose(players: readonly PublicPlayer[], meId: string | null, linesToWin = LINES_TO_WIN): PublicPlayer[] {
  return players.filter((p) => p.userId !== meId && !p.quit && p.linesCompleted === linesToWin - 1);
}

/**
 * Tells each rival's "4 lines" once per game. Feed it every state; it
 * returns the players to announce now. The first state seen for a game
 * (a load, reload or resume) is only recorded, so nobody is announced twice.
 */
export class RivalWatch {
  private gameKey: string | null = null;
  private readonly told = new Set<string>();

  /**
   * `gameKey` names one game in progress (null between games); a new key
   * forgets who was told. Whoever is already close when a key is first seen
   * is recorded, not announced: a new game starts with nobody close, so that
   * only ever skips old news after a reload or resume.
   */
  update(gameKey: string | null, players: readonly PublicPlayer[], meId: string | null, linesToWin = LINES_TO_WIN): PublicPlayer[] {
    const close = gameKey === null ? [] : rivalsClose(players, meId, linesToWin);
    if (gameKey !== this.gameKey) {
      this.gameKey = gameKey;
      this.told.clear();
      close.forEach((p) => this.told.add(p.userId));
      return [];
    }
    const fresh = close.filter((p) => !this.told.has(p.userId));
    fresh.forEach((p) => this.told.add(p.userId));
    return fresh;
  }
}
