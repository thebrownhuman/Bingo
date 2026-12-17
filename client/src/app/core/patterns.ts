import { BoardSize, RoomSettings, WIN_PATTERNS, WinPattern } from './models';
import { MessageKey } from '../i18n/messages';

/**
 * Patterns on the client (the rules live in shared/src/game/win.pattern.ts):
 * the host picks the winning shape in setup. Classic is today's rule (5
 * lines, 6 on 6x6); any other pattern is won by marking every one of its
 * cells, and every count the server sends (`linesCompleted`) is then
 * pattern cells marked. The cell sets here must match the server's
 * (patterns.spec.ts checks them against the shared module).
 *
 * 6x6 has no single middle: Plus is the two middle rows and the two middle
 * columns, X both diagonals (12 cells, no centre).
 */

/** The room's pattern: Classic when none is set (and from every older server). */
export function patternOf(settings: Pick<RoomSettings, 'pattern'> | null | undefined): WinPattern {
  const p = settings?.pattern;
  return p !== undefined && (WIN_PATTERNS as readonly string[]).includes(p) ? p : 'classic';
}

/** Whether a room plays a pattern other than Classic. */
export function isPatternGame(settings: Pick<RoomSettings, 'pattern'> | null | undefined): boolean {
  return patternOf(settings) !== 'classic';
}

const CELLS = new Map<string, readonly number[]>();

/** The cell indexes of a pattern on a board of this size, ascending (Classic: none). Shared: don't mutate. */
export function patternCells(pattern: WinPattern, size: BoardSize): readonly number[] {
  const key = `${size}:${pattern}`;
  const cached = CELLS.get(key);
  if (cached) return cached;
  const last = size - 1;
  const mids = size === 6 ? [2, 3] : [2];
  const inPattern = (r: number, c: number): boolean => {
    switch (pattern) {
      case 'corners':
        return (r === 0 || r === last) && (c === 0 || c === last);
      case 'x':
        return r === c || r + c === last;
      case 'plus':
        return mids.includes(r) || mids.includes(c);
      case 'frame':
        return r === 0 || r === last || c === 0 || c === last;
      case 'full':
        return true;
      default:
        return false;
    }
  };
  const cells: number[] = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (inPattern(r, c)) cells.push(r * size + c);
  CELLS.set(key, cells);
  return cells;
}

/** What the progress counts up to: lines to win in Classic (5, or 6 on 6x6), else the pattern's cell count. */
export function goalOf(size: BoardSize, pattern: WinPattern = 'classic'): number {
  return pattern === 'classic' ? size : patternCells(pattern, size).length;
}

/** Pattern cells of `layout` whose numbers have been called (Classic: 0; the lines are counted elsewhere). */
export function patternProgress(layout: readonly (number | null)[], called: readonly number[], pattern: WinPattern, size: BoardSize): number {
  if (pattern === 'classic') return 0;
  const calledSet = new Set(called);
  return patternCells(pattern, size).filter((c) => {
    const n = layout[c];
    return n !== null && n !== undefined && calledSet.has(n);
  }).length;
}

const NAME_KEYS: Record<WinPattern, MessageKey> = {
  classic: 'pat.classic',
  corners: 'pat.corners',
  x: 'pat.x',
  plus: 'pat.plus',
  frame: 'pat.frame',
  full: 'pat.full',
};

/** The catalogue key of a pattern's name ("Four corners"). */
export function patternNameKey(pattern: WinPattern): MessageKey {
  return NAME_KEYS[pattern];
}
