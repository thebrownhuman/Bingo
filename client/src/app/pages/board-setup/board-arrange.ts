import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
/** Pure board-arranging logic (tap-to-swap and keyboard focus), kept apart from the component so it's easy to test. */

export const BOARD_SIZE = 5;

/** The board after tapping/activating `index`: the cells and which one (if any) is now selected. */
export interface TapResult {
  cells: number[];
  selected: number | null;
  /** The two values that just traded places, for the screen-reader announcement. */
  swapped: [number, number] | null;
}

/** Returns a copy of `cells` with positions `a` and `b` exchanged. */
export function swapCells(cells: readonly number[], a: number, b: number): number[] {
  const next = [...cells];
  if (a === b || a < 0 || b < 0 || a >= next.length || b >= next.length) return next;
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

/**
 * Tap-to-swap: with nothing selected, a tap selects that cell; tapping the
 * selected cell again deselects it; tapping any other cell swaps the two and
 * clears the selection.
 */
export function tapCell(cells: readonly number[], selected: number | null, index: number): TapResult {
  if (index < 0 || index >= cells.length) return { cells: [...cells], selected, swapped: null };
  if (selected === null) return { cells: [...cells], selected: index, swapped: null };
  if (selected === index) return { cells: [...cells], selected: null, swapped: null };
  return { cells: swapCells(cells, selected, index), selected: null, swapped: [cells[selected], cells[index]] };
}

/** Next focused cell for an arrow/Home/End key in a `size`×`size` grid, or null if the key isn't a grid key. Edges don't wrap. */
export function moveFocus(index: number, key: string, size = BOARD_SIZE): number | null {
  const row = Math.floor(index / size);
  const col = index % size;
  switch (key) {
    case 'ArrowLeft':
      return col > 0 ? index - 1 : index;
    case 'ArrowRight':
      return col < size - 1 ? index + 1 : index;
    case 'ArrowUp':
      return row > 0 ? index - size : index;
    case 'ArrowDown':
      return row < size - 1 ? index + size : index;
    case 'Home':
      return row * size;
    case 'End':
      return row * size + size - 1;
    default:
      return null;
  }
}

/** "Row 2, column 3" for a cell index. */
export function cellPosition(index: number, size = BOARD_SIZE, lang: Lang = 'en'): string {
  return translate(lang, 'bs.position', { row: Math.floor(index / size) + 1, col: (index % size) + 1 });
}
