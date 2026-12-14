import { describe, expect, it } from 'vitest';
import { countCompletedLines } from '../game/board.util';
import { DP_MAX_LEFT, LETHAL_BUDGET_MS, chooseLethalCall } from './bot.lethal';
import { BotView, CallEntry, chooseCall, chooseLayout, seededRng, shuffleWith, uncalledNumbers } from './bot.strategy';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

/** A clock that never moves, so the time budget never cuts sampling short. */
const frozen = { now: () => 0 };

function view(yourLayout: readonly number[], calledNumbers: readonly number[], calls: readonly CallEntry[] = [], lines: Record<string, number> = {}): BotView {
  const ids = new Set(['me', ...calls.map((c) => c.byUserId), ...Object.keys(lines)]);
  return {
    yourLayout,
    calledNumbers,
    calls,
    players: [...ids].map((userId) => ({ userId, linesCompleted: lines[userId] ?? 0, quit: false })),
  };
}

/** A random mid-game position: `count` numbers called in turn by me, o1, o2. */
function position(seed: number, count: number, players = 3): BotView {
  const rng = seededRng(seed);
  const layout = chooseLayout(rng, 'random');
  const called = shuffleWith(IDENTITY, rng).slice(0, count);
  const ids = ['me', 'o1', 'o2', 'o3'].slice(0, players);
  const calls = called.map((number, i) => ({ number, byUserId: ids[i % players] }));
  return view(layout, called, calls);
}

describe('lethal', () => {
  it('always returns a legal number, from the opening to the last call, with 2 to 4 players', () => {
    for (let trial = 0; trial < 120; trial++) {
      const v = position(trial, trial % 25, 2 + (trial % 3));
      const n = chooseLethalCall(v, 'me', seededRng(trial), frozen);
      expect(uncalledNumbers(v.calledNumbers)).toContain(n);
    }
  });

  it('takes an immediate win when one is there', () => {
    // Identity board: rows 0-2 and column 0 done (4 lines). 17 or 25 make a fifth.
    const called = [...IDENTITY.slice(0, 15), 16, 18, 19, 20, 21];
    const winning = uncalledNumbers(called).filter((n) => countCompletedLines(IDENTITY, [...called, n]) >= 5);
    for (let seed = 0; seed < 20; seed++) {
      expect(winning).toContain(chooseLethalCall(view(IDENTITY, called, [], { opp: 0 }), 'me', seededRng(seed), frozen));
    }
  });

  it('returns the last number when only one is left, and throws when none is', () => {
    expect(chooseLethalCall(view(IDENTITY, IDENTITY.filter((n) => n !== 9)), 'me', seededRng(1))).toBe(9);
    expect(() => chooseLethalCall(view(IDENTITY, IDENTITY), 'me', seededRng(1))).toThrow();
  });

  it('is deterministic for a given seed', () => {
    for (const count of [0, 4, 25 - DP_MAX_LEFT - 1, 25 - DP_MAX_LEFT, 18]) {
      const v = position(7 + count, count);
      const a = chooseLethalCall(v, 'me', seededRng(5), frozen);
      const b = chooseLethalCall(v, 'me', seededRng(5), frozen);
      expect(a).toBe(b);
    }
  });

  it('decides within its time budget, even at the slowest point of the game', () => {
    let worst = 0;
    for (let trial = 0; trial < 40; trial++) {
      // Just inside the endgame search, with the most opponents: the costliest decisions.
      const v = position(100 + trial, 25 - DP_MAX_LEFT + (trial % 3), 4);
      const t0 = performance.now();
      chooseLethalCall(v, 'me', seededRng(trial));
      worst = Math.max(worst, performance.now() - t0);
    }
    // Real clock: typical worst case is ~12 ms; the slack keeps a busy CI runner from flaking.
    expect(worst).toBeLessThan(LETHAL_BUDGET_MS + 80);
  });

  it('is reachable through chooseCall', () => {
    const v = position(3, 10);
    expect(chooseCall(v, 'me', 'lethal', seededRng(2))).toBe(chooseCall(v, 'me', 'lethal', seededRng(2)));
  });
});

describe('lethal on a 6x6 board', () => {
  const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);

  function position36(seed: number, count: number, players = 3): BotView {
    const rng = seededRng(seed);
    const layout = chooseLayout(rng, 'random', 6);
    const called = shuffleWith(ID36, rng).slice(0, count);
    const ids = ['me', 'o1', 'o2', 'o3'].slice(0, players);
    const calls = called.map((number, i) => ({ number, byUserId: ids[i % players] }));
    return view(layout, called, calls);
  }

  it('always returns a legal number 1-36, from the opening to the last call', () => {
    for (let trial = 0; trial < 120; trial++) {
      const v = position36(trial, trial % 36, 2 + (trial % 3));
      const n = chooseLethalCall(v, 'me', seededRng(trial), frozen);
      expect(uncalledNumbers(v.calledNumbers, 6)).toContain(n);
    }
  });

  it('takes an immediate win (the 6th line) when one is there', () => {
    // Identity board: rows 0-3 and column 0 done (5 lines); only 26 (the anti-diagonal) makes a 6th.
    const called = [...ID36.slice(0, 25), 31];
    const winning = uncalledNumbers(called, 6).filter((n) => countCompletedLines(ID36, [...called, n]) >= 6);
    expect(winning).toEqual([26]);
    for (let seed = 0; seed < 20; seed++) {
      expect(chooseLethalCall(view(ID36, called, [], { opp: 0 }), 'me', seededRng(seed), frozen)).toBe(26);
    }
  });

  it('finds the fastest win in the endgame search', () => {
    // Identity board, 1-25 called: rows 0-3 (4 lines), 11 numbers left. No call wins now; only
    // 26 and 31 together make two more lines (column 0 and the anti-diagonal), so the search
    // should start on one of them.
    const called = ID36.slice(0, 25);
    expect(36 - called.length).toBeLessThanOrEqual(DP_MAX_LEFT);
    expect(uncalledNumbers(called, 6).filter((n) => countCompletedLines(ID36, [...called, n]) >= 6)).toEqual([]);
    const calls = called.map((number, i) => ({ number, byUserId: i % 2 === 0 ? 'me' : 'opp' }));
    for (let seed = 0; seed < 10; seed++) {
      expect([26, 31]).toContain(chooseLethalCall(view(ID36, called, calls, { opp: seed % 4 }), 'me', seededRng(seed), frozen));
    }
  });

  it('returns the last number when only one is left', () => {
    expect(chooseLethalCall(view(ID36, ID36.filter((n) => n !== 33)), 'me', seededRng(1))).toBe(33);
  });

  it('is deterministic for a given seed', () => {
    for (const count of [0, 6, 36 - DP_MAX_LEFT - 1, 36 - DP_MAX_LEFT, 28]) {
      const v = position36(7 + count, count);
      expect(chooseLethalCall(v, 'me', seededRng(5), frozen)).toBe(chooseLethalCall(v, 'me', seededRng(5), frozen));
    }
  });

  it('decides within its time budget at the slowest point of the game', () => {
    let worst = 0;
    for (let trial = 0; trial < 40; trial++) {
      const v = position36(100 + trial, 36 - DP_MAX_LEFT + (trial % 3), 4);
      const t0 = performance.now();
      chooseLethalCall(v, 'me', seededRng(trial));
      worst = Math.max(worst, performance.now() - t0);
    }
    expect(worst).toBeLessThan(LETHAL_BUDGET_MS + 80);
  });
});
