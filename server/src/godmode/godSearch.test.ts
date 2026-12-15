import { describe, expect, it } from 'vitest';
import { seededRng, shuffleWith } from '../bot/bot.strategy';
import { countCompletedLines } from '../game/board.util';
import {
  AVOID_CAP,
  SearchInput,
  SearchSeat,
  SeatModel,
  _popcount,
  _swapPlanFor,
  decisive,
  fitHuman,
  linesIn,
  searchSuggestion,
} from './godSearch';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/** On the identity board: rows 1-3 and column 4 (four lines). 25 then wins (column 5 and a diagonal), 17 too (column 2). */
const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
/** The uncalled numbers on both diagonals: not a single line with CALLED. */
const NO_LINES = (() => {
  const uncalled = IDENTITY.filter((n) => !CALLED.includes(n));
  const cells = [0, 6, 12, 18, 24, 4];
  const layout: number[] = Array(25).fill(0);
  cells.forEach((cell, i) => (layout[cell] = uncalled[i]));
  const rest = [...CALLED];
  for (let i = 0; i < 25; i++) if (!cells.includes(i)) layout[i] = rest.shift()!;
  return layout;
})();

const seat = (userId: string, layout: readonly number[], model: SeatModel = 'human'): SearchSeat => ({ userId, layout, model });
const callsOf = (numbers: readonly number[], ids: readonly string[]) => numbers.map((number, i) => ({ number, byUserId: ids[i % ids.length] }));
const FAST = { budgetMs: Infinity, maxRollouts: 300 };
const MODELS: SeatModel[] = ['easy', 'normal', 'hard', 'lethal', 'human'];

/** Numbers that would give some other seat 5 lines without giving the holder 5. */
function handing(input: SearchInput): number[] {
  const called = input.calls.map((c) => c.number);
  const holder = input.seats.find((s) => s.userId === input.holderId)!;
  return IDENTITY.filter((n) => !called.includes(n)).filter((n) => {
    const after = [...called, n];
    if (countCompletedLines(holder.layout, after) >= 5) return false;
    return input.seats.some((s) => s !== holder && countCompletedLines(s.layout, after) >= 5);
  });
}

/** A random game cut off after `calls` calls, with nobody on 5 lines yet. */
function randomPosition(seed: number, players: number, calls: number): SearchInput | null {
  const rng = seededRng(seed);
  const ids = Array.from({ length: players }, (_, i) => (i === 0 ? 'h' : `o${i}`));
  const seats = ids.map((id, i) => seat(id, shuffleWith([...IDENTITY], rng), i === 0 ? 'human' : MODELS[Math.floor(rng() * MODELS.length)]));
  const order = shuffleWith([...seats], rng);
  const numbers = shuffleWith([...IDENTITY], rng).slice(0, calls);
  if (seats.some((s) => countCompletedLines(s.layout, numbers) >= 5)) return null;
  return { holderId: 'h', seats: order, calls: callsOf(numbers, order.map((s) => s.userId)) };
}

describe('searchSuggestion', () => {
  it('takes an immediate win, the one alone over one shared', () => {
    const solo = searchSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: callsOf(CALLED, ['h', 'o']) });
    expect(solo).toMatchObject({ best: 25, method: 'win', winChance: 1 });

    // The opponent's board also wins on 25 (but not 17): 17 is the win alone.
    const opp = [...IDENTITY];
    [opp[16], opp[15]] = [opp[15], opp[16]]; // 17 and 16 trade places: 17 no longer finishes column 2 for them.
    expect(countCompletedLines(opp, [...CALLED, 25])).toBeGreaterThanOrEqual(5);
    expect(countCompletedLines(opp, [...CALLED, 17])).toBeLessThan(5);
    const alone = searchSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', opp)], calls: callsOf(CALLED, ['h', 'o']) });
    expect(alone.best).toBe(17);
  });

  it('a shared win is still taken when no win alone exists', () => {
    const r = searchSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', IDENTITY)], calls: callsOf(CALLED, ['h', 'o']) });
    expect([17, 25]).toContain(r.best);
    expect(r.method).toBe('win');
    expect(r.avoid).not.toContain(r.best);
    // A sure win together still counts as a win: chance 1, as the exact search would say.
    expect(r.winChance).toBe(1);
  });

  it('avoids every number that hands an opponent the win, and never suggests one', () => {
    for (const model of MODELS) {
      for (const order of [['h', 'o'], ['o', 'h']]) {
        const seats = order.map((id) => (id === 'h' ? seat('h', NO_LINES) : seat('o', IDENTITY, model)));
        const input = { holderId: 'h', seats, calls: callsOf(CALLED, order) };
        const r = searchSuggestion(input, FAST);
        expect(handing(input).sort()).toEqual([17, 25]);
        expect(r.avoid).toEqual(expect.arrayContaining([17, 25]));
        expect([17, 25]).not.toContain(r.best);
        expect(r.best).not.toBeNull();
      }
    }
  });

  it('with two opponents, avoids what finishes either of them', () => {
    // A second opponent who finishes on 16 (and 17), not on 25.
    const second = [...IDENTITY];
    [second[15], second[24]] = [second[24], second[15]]; // 16 now sits where 25 was: column 5 and the diagonal finish on 16.
    const input = { holderId: 'h', seats: [seat('h', NO_LINES), seat('o', IDENTITY, 'hard'), seat('p', second)], calls: callsOf(CALLED, ['h', 'o', 'p']) };
    const hands = handing(input);
    expect(hands).toEqual(expect.arrayContaining([16, 17, 25]));
    const r = searchSuggestion(input, FAST);
    expect(r.avoid).toEqual(expect.arrayContaining(hands));
    expect(hands).not.toContain(r.best);
  });

  it('never hands an opponent the win when another number exists (random positions, exact and rollouts)', () => {
    let checked = 0;
    for (let seed = 1; checked < 160; seed++) {
      const players = [2, 3, 4, 6, 8][seed % 5];
      const input = randomPosition(seed, players, 12 + (seed % 10));
      if (!input) continue;
      const hands = handing(input);
      const left = 25 - input.calls.length;
      if (hands.length === 0 || hands.length === left) continue;
      const r = searchSuggestion(input, FAST);
      if (r.method === 'win' || r.method === 'swap') continue;
      checked++;
      expect(hands).not.toContain(r.best);
      for (const n of hands) expect(r.avoid).toContain(n);
    }
  });

  it('avoid: never the suggestion, never a called number, at most AVOID_CAP unless they all hand a win', () => {
    for (let seed = 1; seed < 80; seed++) {
      const input = randomPosition(seed * 7, 2 + (seed % 4), 8 + (seed % 12));
      if (!input) continue;
      const r = searchSuggestion(input, FAST);
      const called = input.calls.map((c) => c.number);
      expect(r.avoid).not.toContain(r.best);
      for (const n of r.avoid) expect(called).not.toContain(n);
      expect(new Set(r.avoid).size).toBe(r.avoid.length);
      const hands = handing(input);
      expect(r.avoid.filter((n) => !hands.includes(n)).length).toBeLessThanOrEqual(AVOID_CAP);
      if (r.best !== null) expect(called).not.toContain(r.best);
    }
  });

  it('gives a win chance from the exact endgame only', () => {
    let exact = 0;
    let rollouts = 0;
    for (let seed = 1; exact < 5 || rollouts < 5; seed++) {
      const input = randomPosition(seed * 13, 3, seed % 2 ? 12 : 4);
      if (!input) continue;
      const r = searchSuggestion(input, FAST);
      if (r.method === 'exact') {
        exact++;
        expect(r.winChance).toBeGreaterThanOrEqual(0);
        expect(r.winChance).toBeLessThanOrEqual(1);
      } else if (r.method === 'rollouts') {
        rollouts++;
        expect(r.winChance).toBeNull();
      }
    }
  });

  it('keeps to its time budget, and still answers', () => {
    const input = randomPosition(4242, 8, 3)!;
    let t = 0;
    const r = searchSuggestion(input, { budgetMs: 20, now: () => (t += 1) });
    expect(r.method).toBe('rollouts');
    expect(r.best).not.toBeNull();
    // 20 ms of a clock that moves 1 ms a read: far fewer than the 6000-rollout cap.
    expect(r.work).toBeLessThan(6000);

    // The exact endgame gives way to rollouts when it cannot finish in time.
    const late = randomPosition(77, 4, 9)!;
    let u = 0;
    expect(searchSuggestion(late, FAST).method).toBe('exact');
    const slow = searchSuggestion(late, { budgetMs: 1, now: () => (u += 1) });
    expect(slow.method).toBe('rollouts');
    expect(slow.best).not.toBeNull();
  });

  it('a lone player left: any number wins in the end, the greedy one is suggested', () => {
    const r = searchSuggestion({ holderId: 'h', seats: [seat('h', NO_LINES)], calls: callsOf(CALLED, ['h']) });
    expect(r.best).not.toBeNull();
    expect(r.avoid).toEqual([]);
  });

  it('nothing for a holder who is not seated, or with nothing left to call', () => {
    expect(searchSuggestion({ holderId: 'x', seats: [seat('h', IDENTITY)], calls: [] }).best).toBeNull();
    expect(searchSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: callsOf(IDENTITY, ['h', 'o']) }).best).toBeNull();
  });
});

describe('swap plans', () => {
  /** Fewest marks to move for 5 lines, by brute force over every 5 of the 12 lines. */
  function bruteSwaps(marked: number, have: number): number {
    const lines: number[] = [];
    for (let r = 0; r < 5; r++) lines.push(0b11111 << (r * 5));
    for (let c = 0; c < 5; c++) lines.push([0, 1, 2, 3, 4].reduce((m, r) => m | (1 << (r * 5 + c)), 0));
    lines.push([0, 6, 12, 18, 24].reduce((m, c) => m | (1 << c), 0), [4, 8, 12, 16, 20].reduce((m, c) => m | (1 << c), 0));
    let best = Infinity;
    const pick = (start: number, k: number, union: number) => {
      if (k === 5) {
        if (_popcount(union) <= have) best = Math.min(best, _popcount(union & ~marked));
        return;
      }
      for (let l = start; l < 12; l++) pick(l + 1, k + 1, union | lines[l]);
    };
    pick(0, 0, 0);
    return best;
  }

  it('finds the fewest swaps, and each suggested swap brings the win one closer', () => {
    const rng = seededRng(9);
    for (let t = 0; t < 300; t++) {
      const have = 16 + Math.floor(rng() * 9);
      const cells = shuffleWith(Array.from({ length: 25 }, (_, i) => i), rng).slice(0, have);
      let marked = cells.reduce((m, c) => m | (1 << c), 0);
      const need = bruteSwaps(marked, have);
      const plan = _swapPlanFor(marked, have, 25);
      if (need === 0) {
        expect(plan).toBeNull();
        continue;
      }
      expect(plan!.left).toBe(need);
      for (let left = need; left > 0; left--) {
        const step = _swapPlanFor(marked, have, 25)!;
        expect(step.left).toBe(left);
        expect(marked & (1 << step.a)).toBe(0);
        expect(marked & (1 << step.b)).not.toBe(0);
        marked = (marked | (1 << step.a)) & ~(1 << step.b);
      }
      expect(linesIn(marked)).toBeGreaterThanOrEqual(5);
    }
  });

  it('respects the most swaps worth suggesting', () => {
    expect(_swapPlanFor(0b1111111111111111, 16, 3)).toBeNull();
  });

  it('decisive: a swap that wins on the spot, only with the swap switch on', () => {
    // Both boards win together on 17 and 25 (no win alone by calling); moving the mark on 22 (cell 21) to 25's cell wins now.
    const input = { holderId: 'h', seats: [seat('h', IDENTITY), seat('o', IDENTITY)], calls: callsOf(CALLED, ['h', 'o']) };
    expect(decisive(input)).toMatchObject({ method: 'win' });
    const r = decisive({ ...input, swaps: true })!;
    expect(r.method).toBe('swap');
    expect(r.best).toBeNull();
    expect(r.swap!.left).toBe(1);
    const after = [...IDENTITY];
    [after[r.swap!.a], after[r.swap!.b]] = [after[r.swap!.b], after[r.swap!.a]];
    expect(countCompletedLines(after, CALLED)).toBeGreaterThanOrEqual(5);
  });

  it('decisive: nothing to say early on, so a search follows', () => {
    expect(decisive(randomPosition(3, 4, 5)!)).toBeNull();
  });
});

describe('fitHuman', () => {
  it('learns a player who always calls the lowest number left', () => {
    const rng = seededRng(21);
    const layout = shuffleWith([...IDENTITY], rng);
    const others = shuffleWith([...IDENTITY], rng);
    const calls: { number: number; byUserId: string }[] = [];
    const called = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const n = i % 2 === 0 ? IDENTITY.find((x) => !called.has(x))! : others.find((x) => !called.has(x))!;
      called.add(n);
      calls.push({ number: n, byUserId: i % 2 === 0 ? 'p' : 'q' });
    }
    const fit = fitHuman(layout, calls, 'p');
    expect(fit.low).toBeGreaterThan(0.6);
    expect(fit.low + fit.greedy + fit.chase + fit.uniform).toBeCloseTo(1, 5);
  });

  it('with no calls seen, keeps close to the prior', () => {
    const fit = fitHuman(shuffleWith([...IDENTITY], seededRng(4)), [], 'p');
    for (const k of ['greedy', 'chase', 'low', 'uniform'] as const) expect(fit[k]).toBeGreaterThan(0.05);
  });
});
