import { describe, expect, it } from 'vitest';
import { seededRng, shuffleWith } from '../bot/bot.strategy';
import { WIN_PATTERNS, WinPattern } from '../types';
import { goalOf, hasWonPattern, patternCells, progressOn } from '../game/win.pattern';
import { SearchInput, SearchSeat, SeatModel, searchSuggestion } from './godSearch';
import { computeSuggestion } from './godSuggest';

/**
 * God mode in a pattern room: the search, the avoid list and the swap
 * planner all aim at the room's pattern instead of lines.
 */

const PATTERNS = WIN_PATTERNS.filter((p) => p !== 'classic');
const FAST = { budgetMs: Infinity, maxRollouts: 200 };
const ids = (size: 5 | 6) => Array.from({ length: size * size }, (_, i) => i + 1);

const seat = (userId: string, layout: readonly number[], model: SeatModel = 'human'): SearchSeat => ({ userId, layout, model });
const callsOf = (numbers: readonly number[], who: readonly string[]) => numbers.map((number, i) => ({ number, byUserId: who[i % who.length] }));

/** A board on which no number left after `called` completes the pattern. */
function quietBoard(called: readonly number[], size: 5 | 6, pattern: WinPattern, seed: number): number[] {
  const all = ids(size);
  const left = all.filter((n) => !called.includes(n));
  let s = seed;
  let board = shuffleWith(all, seededRng(s));
  while (left.some((n) => hasWonPattern(board, [...called, n], pattern))) board = shuffleWith(all, seededRng(++s));
  return board;
}

describe('godSearch in pattern rooms', () => {
  for (const size of [5, 6] as const) {
    for (const pattern of PATTERNS) {
      it(`${size}x${size} ${pattern}: names the winning number and avoids the one that hands a rival the pattern`, () => {
        const id = ids(size);
        const cells = patternCells(pattern, size).map((c) => id[c]);
        const called = cells.slice(0, -1);
        const last = cells[cells.length - 1];
        // The holder wins on `last`. (In Full house the last number completes every board: nothing to avoid.)
        if (pattern === 'full') {
          const r = searchSuggestion({ holderId: 'h', seats: [seat('h', id), seat('o', [...id].reverse())], calls: callsOf(called, ['h', 'o']), pattern }, FAST);
          expect(r).toMatchObject({ best: last, method: 'win' });
          return;
        }
        const other = quietBoard(called, size, pattern, 3);
        const win = searchSuggestion({ holderId: 'h', seats: [seat('h', id), seat('o', other)], calls: callsOf(called, ['h', 'o']), pattern }, FAST);
        expect(win).toMatchObject({ best: last, method: 'win' });
        // A rival on the identity board: `last` hands them the win.
        const mine = quietBoard(called, size, pattern, 11);
        const avoid = searchSuggestion({ holderId: 'h', seats: [seat('h', mine), seat('o', id, 'lethal')], calls: callsOf(called, ['h', 'o']), pattern }, FAST);
        expect(avoid.avoid).toContain(last);
        expect(avoid.best).not.toBe(last);
        expect(avoid.best).not.toBeNull();
        expect(called).not.toContain(avoid.best);
      });
    }
  }

  for (const pattern of PATTERNS) {
    it(`${pattern}: the swap planner moves marked numbers onto the pattern`, () => {
      // Three marked numbers sit off the pattern on the holder's board, the rest of the
      // pattern but one cell is marked: three swaps and the hole's number win.
      if (pattern === 'full') return; // Every cell is on the pattern: nothing to move.
      const id = ids(5);
      const on = patternCells(pattern, 5).map((c) => id[c]);
      const cells = new Set(patternCells(pattern, 5));
      const offPattern = id.filter((_, c) => !cells.has(c));
      const called = [...on.slice(0, on.length - 4), ...offPattern.slice(0, 3)];
      const input: SearchInput = {
        holderId: 'h',
        seats: [seat('h', id), seat('o', quietBoard(called, 5, pattern, 5))],
        calls: callsOf(called, ['h', 'o']),
        pattern,
        swaps: true,
      };
      const r = searchSuggestion(input, FAST);
      expect(r.swap).not.toBeNull();
      if (r.swap) {
        const after = [...id];
        [after[r.swap.a], after[r.swap.b]] = [after[r.swap.b], after[r.swap.a]];
        // A swap only ever raises the holder's pattern progress.
        expect(progressOn(after, called, pattern)).toBeGreaterThan(progressOn(id, called, pattern));
      }
      expect(r.swap!.left).toBeLessThanOrEqual(3);
      expect(r.best === null || !called.includes(r.best)).toBe(true);
    });
  }

  it('the fallback engine aims at the pattern too', () => {
    const id = ids(5);
    const cells = patternCells('corners', 5).map((c) => id[c]);
    const called = cells.slice(0, 3);
    const other = quietBoard(called, 5, 'corners', 9);
    const s = computeSuggestion({
      holderId: 'h',
      seats: [
        { userId: 'h', layout: id, bot: null },
        { userId: 'o', layout: other, bot: null },
      ],
      calls: callsOf(called, ['h', 'o']),
      pattern: 'corners',
    });
    expect(s.best).toBe(cells[3]);
  });
});
