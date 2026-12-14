import { describe, expect, it } from 'vitest';
import { boardLines, boardSizeOf, boardSizeOfCells, boardSpec, countCompletedLines, hasWon, isBoardSize, isFullBoard, pickRandomRemaining, randomFullLayout, shuffle } from './board.util';

/** Identity layout: cell index i holds number i + 1, so row r = r*5+1 .. r*5+5. */
const layout = Array.from({ length: 25 }, (_, i) => i + 1);
const row = (r: number) => [0, 1, 2, 3, 4].map((c) => r * 5 + c + 1);
const col = (c: number) => [0, 1, 2, 3, 4].map((r) => r * 5 + c + 1);
const diag1 = [1, 7, 13, 19, 25];
const diag2 = [5, 9, 13, 17, 21];

describe('countCompletedLines', () => {
  it('is 0 with nothing called', () => {
    expect(countCompletedLines(layout, [])).toBe(0);
  });

  it('counts each row', () => {
    for (let r = 0; r < 5; r++) expect(countCompletedLines(layout, row(r))).toBe(1);
  });

  it('counts each column', () => {
    for (let c = 0; c < 5; c++) expect(countCompletedLines(layout, col(c))).toBe(1);
  });

  it('counts both diagonals', () => {
    expect(countCompletedLines(layout, diag1)).toBe(1);
    expect(countCompletedLines(layout, diag2)).toBe(1);
    expect(countCompletedLines(layout, [...diag1, ...diag2])).toBe(2);
  });

  it('counts mixed lines sharing cells', () => {
    // row 0 + col 0 + diag1 share cell 1
    const called = [...new Set([...row(0), ...col(0), ...diag1])];
    expect(countCompletedLines(layout, called)).toBe(3);
  });

  it('counts all 12 lines when everything is called', () => {
    expect(countCompletedLines(layout, layout)).toBe(12);
  });

  it('treats null cells as unmarked', () => {
    const partial = [...layout] as (number | null)[];
    partial[0] = null;
    expect(countCompletedLines(partial, layout)).toBe(9); // row0, col0, diag1 broken
  });

  it('does not count an incomplete line', () => {
    expect(countCompletedLines(layout, row(0).slice(0, 4))).toBe(0);
  });
});

describe('hasWon', () => {
  it('needs 5 lines', () => {
    const fourRows = [...row(0), ...row(1), ...row(2), ...row(3)];
    expect(hasWon(layout, fourRows)).toBe(false);
    expect(hasWon(layout, [...fourRows, ...row(4)])).toBe(true);
  });
});

describe('shuffle / randomFullLayout', () => {
  it('shuffle returns a permutation and does not mutate input', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const copy = [...input];
    const out = shuffle(input);
    expect(input).toEqual(copy);
    expect([...out].sort((a, b) => a - b)).toEqual(copy);
  });

  it('randomFullLayout is a permutation of 1..25', () => {
    const out = randomFullLayout();
    expect(out).toHaveLength(25);
    expect([...out].sort((a, b) => a - b)).toEqual(layout);
  });
});

describe('pickRandomRemaining', () => {
  it('returns an uncalled number', () => {
    const called = layout.filter((n) => n !== 13);
    expect(pickRandomRemaining(called)).toBe(13);
    for (let i = 0; i < 50; i++) {
      const n = pickRandomRemaining([1, 2, 3]);
      expect(n).not.toBeNull();
      expect(n!).toBeGreaterThanOrEqual(4);
      expect(n!).toBeLessThanOrEqual(25);
    }
  });

  it('returns null when all are called', () => {
    expect(pickRandomRemaining(layout)).toBeNull();
  });
});

describe('board sizes', () => {
  const six = Array.from({ length: 36 }, (_, i) => i + 1);
  const row6 = (r: number) => [0, 1, 2, 3, 4, 5].map((c) => r * 6 + c + 1);
  const col6 = (c: number) => [0, 1, 2, 3, 4, 5].map((r) => r * 6 + c + 1);

  it('describes 5x5 and 6x6', () => {
    expect(boardSpec(5)).toEqual({ size: 5, cells: 25, max: 25, lines: 12, linesToWin: 5 });
    expect(boardSpec(6)).toEqual({ size: 6, cells: 36, max: 36, lines: 14, linesToWin: 6 });
  });

  it('reads the size from settings: missing means 5', () => {
    expect(boardSizeOf(undefined)).toBe(5);
    expect(boardSizeOf({})).toBe(5);
    expect(boardSizeOf({ boardSize: 6 })).toBe(6);
    expect(isBoardSize(5)).toBe(true);
    expect(isBoardSize(6)).toBe(true);
    expect(isBoardSize(7)).toBe(false);
    expect(isBoardSize('6')).toBe(false);
  });

  it('knows a board size from its cell count', () => {
    expect(boardSizeOfCells(25)).toBe(5);
    expect(boardSizeOfCells(36)).toBe(6);
    expect(boardSizeOfCells(0)).toBeNull();
    expect(boardSizeOfCells(49)).toBeNull();
  });

  it('lists the lines of each size: rows, columns, then both diagonals', () => {
    expect(boardLines(5)).toHaveLength(12);
    const lines = boardLines(6);
    expect(lines).toHaveLength(14);
    expect(lines[0]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(lines[6]).toEqual([0, 6, 12, 18, 24, 30]);
    expect(lines[12]).toEqual([0, 7, 14, 21, 28, 35]);
    expect(lines[13]).toEqual([5, 10, 15, 20, 25, 30]);
  });

  it('counts the 14 lines of a 6x6 board', () => {
    expect(countCompletedLines(six, [])).toBe(0);
    for (let r = 0; r < 6; r++) expect(countCompletedLines(six, row6(r))).toBe(1);
    for (let c = 0; c < 6; c++) expect(countCompletedLines(six, col6(c))).toBe(1);
    expect(countCompletedLines(six, [1, 8, 15, 22, 29, 36])).toBe(1);
    expect(countCompletedLines(six, [6, 11, 16, 21, 26, 31])).toBe(1);
    expect(countCompletedLines(six, row6(0).slice(0, 5))).toBe(0);
    expect(countCompletedLines(six, six)).toBe(14);
  });

  it('a 6x6 board needs 6 lines to win', () => {
    const fiveRows = [0, 1, 2, 3, 4].flatMap(row6);
    expect(countCompletedLines(six, fiveRows)).toBe(5);
    expect(hasWon(six, fiveRows)).toBe(false);
    expect(hasWon(six, [...fiveRows, ...row6(5)])).toBe(true);
  });

  it('a 5x5 board still wins on 5 lines', () => {
    const fiveRows = [0, 1, 2, 3, 4].flatMap(row);
    expect(hasWon(layout, fiveRows)).toBe(true);
  });

  it('randomFullLayout and pickRandomRemaining follow the size', () => {
    const out = randomFullLayout(6);
    expect([...out].sort((a, b) => a - b)).toEqual(six);
    expect(pickRandomRemaining(six.filter((n) => n !== 36), 36)).toBe(36);
    expect(pickRandomRemaining(layout, 36)).toBeGreaterThan(25);
    expect(pickRandomRemaining(six, 36)).toBeNull();
  });

  it('checks a full board of either size', () => {
    expect(isFullBoard(layout, 5)).toBe(true);
    expect(isFullBoard(six, 6)).toBe(true);
    expect(isFullBoard(six, 5)).toBe(false);
    expect(isFullBoard(layout, 6)).toBe(false);
    expect(isFullBoard([...six.slice(0, 35), 1], 6)).toBe(false);
    expect(isFullBoard([...six.slice(0, 35), 37], 6)).toBe(false);
    expect(isFullBoard([...six.slice(0, 35), null], 6)).toBe(false);
  });
});
