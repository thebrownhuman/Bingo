import { cellPosition, moveFocus, swapCells, tapCell } from './board-arrange';

describe('board arranging', () => {
  const cells = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];

  it('swapCells exchanges two positions without mutating the input', () => {
    const next = swapCells(cells, 0, 24);
    expect(next[0]).toBe(25);
    expect(next[24]).toBe(1);
    expect(cells[0]).toBe(1);
    expect(swapCells(cells, 3, 3)).toEqual(cells);
    expect(swapCells(cells, -1, 30)).toEqual(cells);
  });

  describe('tapCell', () => {
    it('selects the first tapped cell', () => {
      const r = tapCell(cells, null, 6);
      expect(r.selected).toBe(6);
      expect(r.cells).toEqual(cells);
      expect(r.swapped).toBeNull();
    });

    it('deselects when the selected cell is tapped again', () => {
      const r = tapCell(cells, 6, 6);
      expect(r.selected).toBeNull();
      expect(r.cells).toEqual(cells);
    });

    it('swaps with the second tapped cell and clears the selection', () => {
      const r = tapCell(cells, 6, 12);
      expect(r.selected).toBeNull();
      expect(r.cells[6]).toBe(13);
      expect(r.cells[12]).toBe(7);
      expect(r.swapped).toEqual([7, 13]);
    });

    it('ignores out-of-range taps', () => {
      expect(tapCell(cells, 2, 99)).toEqual({ cells, selected: 2, swapped: null });
    });
  });

  describe('moveFocus', () => {
    it('moves within the 5x5 grid', () => {
      expect(moveFocus(12, 'ArrowLeft')).toBe(11);
      expect(moveFocus(12, 'ArrowRight')).toBe(13);
      expect(moveFocus(12, 'ArrowUp')).toBe(7);
      expect(moveFocus(12, 'ArrowDown')).toBe(17);
      expect(moveFocus(12, 'Home')).toBe(10);
      expect(moveFocus(12, 'End')).toBe(14);
    });

    it('stops at the edges instead of wrapping', () => {
      expect(moveFocus(0, 'ArrowLeft')).toBe(0);
      expect(moveFocus(0, 'ArrowUp')).toBe(0);
      expect(moveFocus(4, 'ArrowRight')).toBe(4);
      expect(moveFocus(24, 'ArrowDown')).toBe(24);
      expect(moveFocus(5, 'ArrowLeft')).toBe(5);
    });

    it('returns null for keys it does not handle', () => {
      expect(moveFocus(3, 'Enter')).toBeNull();
      expect(moveFocus(3, 'a')).toBeNull();
    });
  });

  it('describes cell positions', () => {
    expect(cellPosition(0)).toBe('row 1, column 1');
    expect(cellPosition(13)).toBe('row 3, column 4');
  });
});
