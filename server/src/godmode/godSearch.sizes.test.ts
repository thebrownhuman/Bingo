import { describe, expect, it } from 'vitest';
import { seededRng, shuffleWith } from '../bot/bot.strategy';
import { countCompletedLines } from '../game/board.util';
import { SearchInput, SearchSeat, SeatModel, _linesOfSize, _popcount, _swapPlanForSize, decisive, searchSuggestion } from './godSearch';

/**
 * The deep search on 6x6 boards (two-word masks: cells 0-29 in the low word,
 * 30-35 in the high one) and in teams games. The 5x5 answers are pinned by
 * godSearch.golden.test.ts.
 */

const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);
/** On the identity 6x6 board: rows 1-4 and column 1 (five lines); 26 then makes the anti-diagonal, the sixth. */
const CALLED36 = [...ID36.slice(0, 25), 31];
const LEFT36 = ID36.filter((n) => !CALLED36.includes(n));

const seat = (userId: string, layout: readonly number[], model: SeatModel = 'human', teammate = false): SearchSeat => ({
  userId,
  layout,
  model,
  ...(teammate ? { teammate } : {}),
});
const callsOf = (numbers: readonly number[], ids: readonly string[]) => numbers.map((number, i) => ({ number, byUserId: ids[i % ids.length] }));
const FAST = { budgetMs: Infinity, maxRollouts: 200 };

/** A board that wins on none of the numbers left after `called`. */
function quietBoard(called: readonly number[], all: readonly number[], toWin: number, seed: number): number[] {
  const left = all.filter((n) => !called.includes(n));
  let s = seed;
  let board = shuffleWith([...all], seededRng(s));
  while (left.some((n) => countCompletedLines(board, [...called, n]) >= toWin)) board = shuffleWith([...all], seededRng(++s));
  return board;
}

/** Two-word mask of cells. */
const maskOf = (cells: readonly number[]): [number, number] => {
  let lo = 0;
  let hi = 0;
  for (const c of cells) {
    if (c < 30) lo |= 1 << c;
    else hi |= 1 << (c - 30);
  }
  return [lo, hi];
};
const pop2 = (lo: number, hi: number) => _popcount(lo) + _popcount(hi);

/** Every seat other than the holder (and its teammates) that `n` would hand the win, alone. */
function handing(input: SearchInput, size: number, toWin: number): number[] {
  const called = input.calls.map((c) => c.number);
  const holder = input.seats.find((s) => s.userId === input.holderId)!;
  const ours = input.seats.filter((s) => s === holder || s.teammate);
  const theirs = input.seats.filter((s) => !ours.includes(s));
  const all = Array.from({ length: size * size }, (_, i) => i + 1);
  return all
    .filter((n) => !called.includes(n))
    .filter(
      (n) =>
        theirs.some((s) => countCompletedLines(s.layout as number[], [...called, n]) >= toWin) &&
        !ours.some((s) => countCompletedLines(s.layout as number[], [...called, n]) >= toWin),
    );
}

describe('6x6 lines and swap plans', () => {
  it('counts rows, columns and both diagonals across the two words', () => {
    const row = (r: number) => [0, 1, 2, 3, 4, 5].map((c) => r * 6 + c);
    const col = (c: number) => [0, 1, 2, 3, 4, 5].map((r) => r * 6 + c);
    expect(_linesOfSize(6, ...maskOf(row(0)))).toBe(1);
    expect(_linesOfSize(6, ...maskOf(row(5)))).toBe(1);
    expect(_linesOfSize(6, ...maskOf(col(0)))).toBe(1);
    expect(_linesOfSize(6, ...maskOf(col(5)))).toBe(1);
    expect(_linesOfSize(6, ...maskOf([0, 7, 14, 21, 28, 35]))).toBe(1);
    expect(_linesOfSize(6, ...maskOf([5, 10, 15, 20, 25, 30]))).toBe(1);
    expect(_linesOfSize(6, ...maskOf(ID36.map((n) => n - 1)))).toBe(14);
    expect(_linesOfSize(6, ...maskOf(row(5).slice(1)))).toBe(0);
  });

  it('finds the fewest swaps for 6 lines (brute force over every 6 of the 14 lines)', () => {
    const lines: [number, number][] = [];
    for (let r = 0; r < 6; r++) lines.push(maskOf([0, 1, 2, 3, 4, 5].map((c) => r * 6 + c)));
    for (let c = 0; c < 6; c++) lines.push(maskOf([0, 1, 2, 3, 4, 5].map((r) => r * 6 + c)));
    lines.push(maskOf([0, 7, 14, 21, 28, 35]), maskOf([5, 10, 15, 20, 25, 30]));
    const brute = (lo: number, hi: number, have: number) => {
      let best = Infinity;
      const pick = (start: number, k: number, uLo: number, uHi: number) => {
        if (k === 6) {
          if (pop2(uLo, uHi) <= have) best = Math.min(best, pop2(uLo & ~lo, uHi & ~hi));
          return;
        }
        for (let l = start; l < 14; l++) pick(l + 1, k + 1, uLo | lines[l][0], uHi | lines[l][1]);
      };
      pick(0, 0, 0, 0);
      return best;
    };
    const rng = seededRng(11);
    for (let t = 0; t < 120; t++) {
      const have = 24 + Math.floor(rng() * 10);
      const cells = shuffleWith(Array.from({ length: 36 }, (_, i) => i), rng).slice(0, have);
      let [lo, hi] = maskOf(cells);
      const need = brute(lo, hi, have);
      const plan = _swapPlanForSize(6, lo, hi, have, 36);
      // No six lines fit in fewer than 26 cells: nothing to plan.
      if (need === 0 || need === Infinity) {
        expect(plan).toBeNull();
        continue;
      }
      expect(plan!.left).toBe(need);
      for (let left = need; left > 0; left--) {
        const step = _swapPlanForSize(6, lo, hi, have, 36)!;
        expect(step.left).toBe(left);
        const [aLo, aHi] = maskOf([step.a]);
        const [bLo, bHi] = maskOf([step.b]);
        expect((lo & aLo) | (hi & aHi)).toBe(0);
        expect((lo & bLo) | (hi & bHi)).not.toBe(0);
        lo = (lo | aLo) & ~bLo;
        hi = (hi | aHi) & ~bHi;
      }
      expect(_linesOfSize(6, lo, hi)).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('searchSuggestion on 6x6', () => {
  const OTHER = quietBoard(CALLED36, ID36, 6, 1);

  it('takes the sixth line at once', () => {
    const input = { holderId: 'h', seats: [seat('h', ID36), seat('o', OTHER)], calls: callsOf(CALLED36, ['h', 'o']) };
    const r = searchSuggestion(input, FAST);
    expect(r).toMatchObject({ best: 26, method: 'win', winChance: 1 });
  });

  it('avoids the number that hands an opponent 6 lines, and never suggests it', () => {
    const input = { holderId: 'h', seats: [seat('h', OTHER), seat('o', ID36, 'lethal')], calls: callsOf(CALLED36, ['h', 'o']) };
    const r = searchSuggestion(input, FAST);
    expect(r.avoid).toContain(26);
    expect(r.best).not.toBe(26);
    expect(LEFT36).toContain(r.best);
  });

  it('offers a swap that wins on the spot, with the swap switch on', () => {
    // Both boards win together on 26 (no win alone); with 36 called too, moving its mark (cell 35) to 26's cell wins now.
    const called = [...CALLED36, 36];
    const input = { holderId: 'h', seats: [seat('h', ID36), seat('o', ID36)], calls: callsOf(called, ['h', 'o']), swaps: true };
    const r = decisive(input)!;
    expect(r.method).toBe('swap');
    expect(r.swap!.left).toBe(1);
    for (const c of [r.swap!.a, r.swap!.b]) expect(c >= 0 && c <= 35).toBe(true);
    const after = [...ID36];
    [after[r.swap!.a], after[r.swap!.b]] = [after[r.swap!.b], after[r.swap!.a]];
    expect(r.best).toBeNull();
    expect(countCompletedLines(after, called)).toBeGreaterThanOrEqual(6);
  });

  it('random positions: answers within 1-36, never hands an opponent the win while a safe number is left; exact gives a win chance', () => {
    const rng = seededRng(21);
    const methods = new Set<string>();
    for (let t = 0; t < 30; t++) {
      const P = 2 + (t % 2);
      const ids = ['h', 'o', 'p'].slice(0, P);
      const boards = ids.map(() => shuffleWith([...ID36], rng));
      const calledCount = 20 + Math.floor(rng() * 8);
      const called = shuffleWith([...ID36], rng).slice(0, calledCount);
      if (boards.some((b) => countCompletedLines(b, called) >= 6)) continue;
      const input: SearchInput = {
        holderId: 'h',
        seats: ids.map((id, i) => seat(id, boards[i], i === 0 ? 'human' : 'hard')),
        calls: callsOf(called, ids),
      };
      const r = searchSuggestion(input, FAST);
      methods.add(r.method);
      const left = ID36.filter((n) => !called.includes(n));
      expect(left).toContain(r.best);
      for (const n of r.avoid) expect(left).toContain(n);
      const bad = handing(input, 6, 6);
      if (bad.length < left.length) expect(bad).not.toContain(r.best);
      // A probability, up to float rounding of the expectimax sums.
      if (r.method === 'exact') expect(r.winChance! >= 0 && r.winChance! <= 1 + 1e-6).toBe(true);
      if (r.method === 'rollouts') expect(r.winChance).toBeNull();
    }
    expect(methods.has('exact')).toBe(true);
  });
});

describe('teams', () => {
  const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
  /** Identity 5x5: rows 1-3 and column 4. 25 then wins, 17 too. */
  const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
  const QUIET = quietBoard(CALLED, ID25, 5, 2);

  it("a number that finishes a teammate's board is the team's win: taken, never avoided", () => {
    const seats = [seat('h', QUIET), seat('m', ID25, 'hard', true), seat('o', QUIET, 'hard')];
    const r = searchSuggestion({ holderId: 'h', seats, calls: callsOf(CALLED, ['h', 'm', 'o']) }, FAST);
    expect([17, 25]).toContain(r.best);
    expect(r.method).toBe('win');
    expect(r.winChance).toBe(1);
    expect(r.avoid).toEqual([]);
  });

  it('the same board on the other team is a threat: avoided', () => {
    const seats = [seat('h', QUIET), seat('m', ID25, 'hard'), seat('o', QUIET, 'hard')];
    const r = searchSuggestion({ holderId: 'h', seats, calls: callsOf(CALLED, ['h', 'm', 'o']) }, FAST);
    expect(r.avoid).toEqual(expect.arrayContaining([17, 25]));
    expect([17, 25]).not.toContain(r.best);
  });

  it('random 2v2 positions on both sizes: never hands the other team the win while a safe number is left, never avoids a teammate-only finish', () => {
    const rng = seededRng(33);
    for (const size of [5, 6] as const) {
      const all = Array.from({ length: size * size }, (_, i) => i + 1);
      for (let t = 0; t < 25; t++) {
        const ids = ['h', 'x', 'm', 'y'];
        const boards = ids.map(() => shuffleWith([...all], rng));
        const called = shuffleWith([...all], rng).slice(0, size === 5 ? 14 + Math.floor(rng() * 6) : 20 + Math.floor(rng() * 8));
        if (boards.some((b) => countCompletedLines(b, called) >= size)) continue;
        const input: SearchInput = {
          holderId: 'h',
          seats: ids.map((id, i) => seat(id, boards[i], i === 0 ? 'human' : 'hard', id === 'm')),
          calls: callsOf(called, ids),
        };
        const r = searchSuggestion(input, FAST);
        const left = all.filter((n) => !called.includes(n));
        expect(left).toContain(r.best);
        const bad = handing(input, size, size);
        if (bad.length < left.length) expect(bad).not.toContain(r.best);
        const mateOnly = left.filter((n) => countCompletedLines(boards[2], [...called, n]) >= size);
        for (const n of mateOnly) expect(r.avoid).not.toContain(n);
      }
    }
  });
});
