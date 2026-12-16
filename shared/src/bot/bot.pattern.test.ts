import { describe, expect, it } from 'vitest';
import { WIN_PATTERNS, WinPattern } from '../types';
import { goalOf, hasWonPattern, patternCells, progressOn } from '../game/win.pattern';
import { chooseLethalCall } from './bot.lethal';
import { BotView, CallEntry, LEVELS, chooseCall, chooseLayout, edgeSwapsFor, exploitLineSets, layoutSwapsFor, seededRng, shuffleWith, uncalledNumbers } from './bot.strategy';
import { simulateGame } from './bot.sim';

/**
 * Patterns for the bots: every level plays a legal, sensible game toward the
 * room's shape; the exploit layout puts the early numbers on the pattern;
 * Lethal never hands a rival the win when another call is safe.
 */

const PATTERNS = WIN_PATTERNS.filter((p) => p !== 'classic');
const frozen = { now: () => 0 };

function view(pattern: WinPattern, yourLayout: readonly number[], calledNumbers: readonly number[], calls: readonly CallEntry[] = [], ids = ['me', 'o1']): BotView {
  return {
    yourLayout,
    calledNumbers,
    calls,
    players: ids.map((userId) => ({ userId, linesCompleted: 0, quit: false })),
    settings: { pattern },
  };
}

describe('bots in pattern games', () => {
  for (const size of [5, 6] as const) {
    for (const pattern of PATTERNS) {
      it(`${size}x${size} ${pattern}: the exploit layout puts the lowest numbers on the pattern`, () => {
        const cells = patternCells(pattern, size);
        const goal = goalOf(size, pattern);
        for (let seed = 0; seed < 10; seed++) {
          const board = chooseLayout(seededRng(seed), 'exploit', size, pattern);
          expect([...board].sort((a, b) => a - b)).toEqual(Array.from({ length: size * size }, (_, i) => i + 1));
          // The pattern holds the lowest numbers, all but the one traded for a late number (none in Full house).
          const late = size * size - goal;
          const swaps = layoutSwapsFor('exploit', late, pattern);
          expect(swaps).toBe(pattern === 'full' ? 0 : 1);
          const onPattern = cells.map((c) => board[c]);
          expect(onPattern.filter((n) => n <= goal)).toHaveLength(goal - swaps);
        }
        // The exploit line sets are the pattern's cells.
        const sets = exploitLineSets(size, pattern);
        expect(sets.flat().sort((a, b) => a - b)).toEqual([...cells].sort((a, b) => a - b));
      });
    }
  }

  it("two bots' exploit boards rarely need the same numbers for the pattern", () => {
    const rng = seededRng(7);
    for (const pattern of ['corners', 'x', 'frame'] as const) {
      let same = 0;
      for (let i = 0; i < 200; i++) {
        const key = (b: number[]) => patternCells(pattern, 5).map((c) => b[c]).sort((x, y) => x - y).join();
        if (key(chooseLayout(rng, 'exploit', 5, pattern)) === key(chooseLayout(rng, 'exploit', 5, pattern))) same++;
      }
      expect(same, pattern).toBeLessThan(20);
    }
    // Classic boards trade nothing.
    expect(layoutSwapsFor('exploit', 9, 'classic')).toBe(0);
    expect(layoutSwapsFor('edge', 9, 'classic')).toBe(2);
  });

  it('Full house has no late numbers: the layout needs no edge swaps', () => {
    expect(edgeSwapsFor(0)).toBe(0);
    for (let seed = 0; seed < 5; seed++) expect(chooseLayout(seededRng(seed), 'exploit', 5, 'full')).toHaveLength(25);
  });

  for (const pattern of PATTERNS) {
    it(`${pattern}: every level calls legal numbers and a game always ends with the pattern done`, () => {
      for (let seed = 0; seed < 6; seed++) {
        const levels = LEVELS;
        const seats = [0, 1, 2].map((i) => ({ kind: 'bot' as const, level: levels[(seed + i) % levels.length] }));
        const r = simulateGame(seats, seededRng(seed * 31 + 7), seed % 2 === 0 ? 5 : 6, pattern);
        expect(r.winners).toBeGreaterThan(0);
        const size = seed % 2 === 0 ? 5 : 6;
        // The game stopped on the first call that completed someone's pattern.
        expect(r.calls).toBeLessThanOrEqual(size * size);
        expect(r.calls).toBeGreaterThanOrEqual(goalOf(size, pattern));
      }
    });

    it(`${pattern}: Hard and Lethal call a number on their own pattern while one is open`, () => {
      for (let seed = 0; seed < 12; seed++) {
        const rng = seededRng(seed);
        const layout = chooseLayout(rng, 'random', 5);
        const others = shuffleWith(Array.from({ length: 25 }, (_, i) => i + 1), rng).slice(0, 4);
        const v = view(pattern, layout, others, others.map((number, i) => ({ number, byUserId: i % 2 ? 'me' : 'o1' })));
        const open = patternCells(pattern, 5).map((c) => layout[c]).filter((n) => !others.includes(n));
        if (open.length === 0) continue;
        expect(open).toContain(chooseCall(v, 'me', 'hard', seededRng(seed)));
        expect(open).toContain(chooseLethalCall(v, 'me', seededRng(seed), frozen));
      }
    });
  }

  it('Lethal takes an immediate pattern win', () => {
    const id = Array.from({ length: 25 }, (_, i) => i + 1);
    for (const pattern of PATTERNS) {
      const cells = patternCells(pattern, 5).map((c) => id[c]);
      const called = cells.slice(0, -1);
      const last = cells[cells.length - 1];
      for (let seed = 0; seed < 5; seed++) {
        const n = chooseLethalCall(view(pattern, id, called), 'me', seededRng(seed), frozen);
        expect(hasWonPattern(id, [...called, n], pattern)).toBe(true);
        expect(n).toBe(last);
      }
    }
  });

  it('Lethal always returns a legal number in a pattern game, from opening to the last call', () => {
    for (const pattern of PATTERNS) {
      for (let trial = 0; trial < 30; trial++) {
        const rng = seededRng(trial);
        const size = trial % 2 === 0 ? 5 : 6;
        const max = size * size;
        const layout = chooseLayout(rng, 'random', size);
        const called = shuffleWith(Array.from({ length: max }, (_, i) => i + 1), rng).slice(0, trial % (max - 1));
        const calls = called.map((number, i) => ({ number, byUserId: ['me', 'o1', 'o2'][i % 3] }));
        const v = { ...view(pattern, layout, called, calls, ['me', 'o1', 'o2']) };
        const n = chooseLethalCall(v, 'me', seededRng(trial), frozen);
        expect(uncalledNumbers(called, size)).toContain(n);
        expect(progressOn(layout, called, pattern)).toBeLessThan(goalOf(size, pattern) + 1);
      }
    }
  });
});
