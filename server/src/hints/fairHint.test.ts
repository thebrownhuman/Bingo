import { describe, expect, it } from 'vitest';
import { linesOn } from '../bot/bot.strategy';
import { seededRng, shuffleWith } from '../bot/bot.rng';
import { HintView, fairHint, hintReason, hintSeed } from './fairHint';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const FIXED = { budgetMs: Infinity };

/** A random position nobody has won yet: `players` seats, the holder first, `n` calls in turn order. */
function position(seed: number, players: number, n: number): { view: HintView; boards: number[][]; called: number[] } {
  const rng = seededRng(seed);
  for (;;) {
    const boards = Array.from({ length: players }, () => shuffleWith(IDENTITY, rng));
    const called = shuffleWith(IDENTITY, rng).slice(0, n);
    if (boards.some((b) => linesOn(b, called) >= 5)) continue;
    const ids = boards.map((_, i) => `p${i}`);
    return {
      boards,
      called,
      view: {
        holderId: 'p0',
        layout: boards[0],
        calls: called.map((number, i) => ({ number, byUserId: ids[i % players] })),
        players: ids.map((userId, i) => ({ userId, linesCompleted: linesOn(boards[i], called), quit: false })),
      },
    };
  }
}

describe('fairHint', () => {
  it('never suggests a called number, at any stage of the game', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const { view, called } = position(seed, 2 + (seed % 7), seed % 20);
      const hint = fairHint(view, FIXED);
      expect(hint).not.toBeNull();
      expect(called).not.toContain(hint!.number);
      expect(hint!.number).toBeGreaterThanOrEqual(1);
      expect(hint!.number).toBeLessThanOrEqual(25);
      expect(hint!.reason.length).toBeGreaterThan(0);
    }
  });

  it('gives the same hint for the same view, every time', () => {
    for (let seed = 1; seed <= 15; seed++) {
      const { view } = position(seed, 4, 8);
      const copy: HintView = JSON.parse(JSON.stringify(view));
      expect(fairHint(copy, FIXED)).toEqual(fairHint(view, FIXED));
      expect(hintSeed(copy)).toBe(hintSeed(view));
    }
  });

  it('takes a winning number when there is one', () => {
    // Identity board, rows 1-4 done and 21-24 called: 25 completes row 5, column 5 and the diagonal.
    const called = IDENTITY.filter((n) => n !== 25 && n !== 5 && n !== 20);
    const view: HintView = {
      holderId: 'me',
      layout: IDENTITY,
      calls: called.map((number) => ({ number, byUserId: 'me' })),
      players: [
        { userId: 'me', linesCompleted: linesOn(IDENTITY, called), quit: false },
        { userId: 'you', linesCompleted: 0, quit: false },
      ],
    };
    const hint = fairHint(view, FIXED)!;
    expect(linesOn(IDENTITY, [...called, hint.number])).toBeGreaterThanOrEqual(5);
    expect(hint.reason).toBe('wins the game');
  });

  it('has nothing to suggest with no number left or an unfinished board', () => {
    const all = IDENTITY.map((number) => ({ number, byUserId: 'me' }));
    const players = [{ userId: 'me', linesCompleted: 12, quit: false }];
    expect(fairHint({ holderId: 'me', layout: IDENTITY, calls: all, players }, FIXED)).toBeNull();
    const holes = [...IDENTITY.slice(0, 24), null];
    expect(fairHint({ holderId: 'me', layout: holes, calls: [], players }, FIXED)).toBeNull();
  });
});

describe('hintReason (own board only)', () => {
  it('names a win, completed lines, and progress on the best line', () => {
    // Row 1 has 1-4 called: 5 completes it.
    expect(hintReason(IDENTITY, [1, 2, 3, 4], 5)).toBe('completes your 1st line');
    // Rows 1-2 done, row 3 has 11-14: 15 is the 3rd line.
    expect(hintReason(IDENTITY, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], 15)).toBe('completes your 3rd line');
    // 1 finishes row 1 and column 1 at once.
    expect(hintReason(IDENTITY, [2, 3, 4, 5, 6, 11, 16, 21], 1)).toBe('completes 2 lines at once');
    // 3 called in row 1 and column 4's 9, 14, 19: 4 takes both to 4 marks.
    expect(hintReason(IDENTITY, [1, 2, 3, 9, 14, 19], 4)).toBe('gets 2 lines to 4 marks');
    expect(hintReason(IDENTITY, [1, 2], 3)).toBe('gets a line to 3 marks');
    expect(hintReason(IDENTITY, [], 13)).toBe('starts 4 new lines');
    expect(hintReason(IDENTITY, [], 2)).toBe('starts 2 new lines');
  });
});

describe('fairHint on a 6x6 board', () => {
  const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);
  const view36 = (layout: number[], called: number[]): HintView => ({
    holderId: 'me',
    layout,
    calls: called.map((number, i) => ({ number, byUserId: i % 2 === 0 ? 'me' : 'opp' })),
    players: [
      { userId: 'me', linesCompleted: linesOn(layout, called), quit: false },
      { userId: 'opp', linesCompleted: 0, quit: false },
    ],
  });

  it('suggests only uncalled numbers 1-36', () => {
    const rng = seededRng(6);
    for (let trial = 0; trial < 20; trial++) {
      const layout = shuffleWith(ID36, rng);
      const called = shuffleWith(ID36, rng).slice(0, trial);
      const hint = fairHint(view36(layout, called), { ...FIXED, maxSamples: 20 })!;
      expect(hint.number).toBeGreaterThanOrEqual(1);
      expect(hint.number).toBeLessThanOrEqual(36);
      expect(called).not.toContain(hint.number);
    }
  });

  it('points at the winning 6th line and says so', () => {
    // Identity board: rows 0-3 and column 0 done (5 lines); 26 completes the anti-diagonal.
    const called = [...ID36.slice(0, 25), 31];
    expect(fairHint(view36(ID36, called), FIXED)).toEqual({ number: 26, reason: 'wins the game' });
  });

  it('counts lines on 6: the 5th line does not win', () => {
    // Rows 0-3 done; 31 finishes column 0, the 5th line of 6.
    expect(hintReason(ID36, ID36.slice(0, 25), 31)).toBe('completes your 5th line');
    expect(hintReason(ID36, [...ID36.slice(0, 4), 5], 6)).toBe('completes your 1st line');
    expect(hintReason(ID36, [1, 2, 3, 4], 5)).toBe('gets a line to 5 marks');
  });

  it('a board of the wrong size gets no hint', () => {
    expect(fairHint(view36(ID36.slice(0, 30), []), FIXED)).toBeNull();
  });
});
