import { describe, expect, it } from 'vitest';
import { countCompletedLines, hasWon, pickRandomRemaining, randomFullLayout, shuffle } from './board.util';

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
