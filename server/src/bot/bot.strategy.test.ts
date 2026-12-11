import { describe, expect, it } from 'vitest';
import { countCompletedLines } from '../game/board.util';
import {
  BotView,
  LEVELS,
  MIN_FIVE_LINE_CELLS,
  chooseCall,
  chooseLayout,
  dangerScores,
  opponentBeliefs,
  seededRng,
  shuffleWith,
  uncalledNumbers,
} from './bot.strategy';
import { simulateGame } from './bot.sim';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

describe('chooseLayout', () => {
  it('returns each of 1-25 exactly once, for both styles', () => {
    const rng = seededRng(1);
    for (let i = 0; i < 200; i++) {
      for (const style of ['exploit', 'random'] as const) {
        const layout = chooseLayout(rng, style);
        expect(layout).toHaveLength(25);
        expect([...layout].sort((a, b) => a - b)).toEqual(IDENTITY);
      }
    }
  });

  it('exploit layout completes 5 lines once 1-16 are called (minimal 16-cell union)', () => {
    expect(MIN_FIVE_LINE_CELLS).toBe(16);
    const rng = seededRng(2);
    for (let i = 0; i < 50; i++) {
      const layout = chooseLayout(rng, 'exploit');
      expect(countCompletedLines(layout, IDENTITY.slice(0, 16))).toBeGreaterThanOrEqual(5);
    }
  });
});

describe('chooseCall', () => {
  it('never returns an illegal number, at any level, from any position', () => {
    const rng = seededRng(3);
    for (let trial = 0; trial < 300; trial++) {
      const layout = chooseLayout(rng, 'random');
      const calledCount = Math.floor(rng() * 25);
      const called = shuffleWith(IDENTITY, rng).slice(0, calledCount);
      const calls = called.map((number, i) => ({ number, byUserId: i % 3 === 0 ? 'me' : `o${i % 3}`, auto: i % 7 === 0 }));
      for (const level of LEVELS) {
        const n = chooseCall({ selfId: 'me', layout, called, calls }, level, rng);
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(25);
        expect(called).not.toContain(n);
      }
    }
  });

  it('returns the last number when only one is left, and throws when none is', () => {
    const called = IDENTITY.filter((n) => n !== 13);
    for (const level of LEVELS) expect(chooseCall({ selfId: 'me', layout: IDENTITY, called }, level, seededRng(4))).toBe(13);
    expect(() => chooseCall({ selfId: 'me', layout: IDENTITY, called: IDENTITY }, 'normal')).toThrow();
  });

  it('normal and hard take an immediate win when one is available', () => {
    // Identity board: rows 0-2 complete (1..15), plus 16, 18, 19, 20 and 21.
    // That is 4 lines (rows 0-2, column 0). Winning numbers: 17 (row 3) and
    // 25 (main diagonal 1,7,13,19,25). Others like 22-24 only push lines along.
    const called = [...IDENTITY.slice(0, 15), 16, 18, 19, 20, 21];
    expect(countCompletedLines(IDENTITY, called)).toBe(4);
    const winning = uncalledNumbers(called).filter((n) => countCompletedLines(IDENTITY, [...called, n]) >= 5);
    expect(winning.length).toBeGreaterThan(0);
    expect(winning.length).toBeLessThan(uncalledNumbers(called).length);
    for (let seed = 0; seed < 50; seed++) {
      for (const level of ['normal', 'hard'] as const) {
        expect(winning).toContain(chooseCall({ selfId: 'me', layout: IDENTITY, called }, level, seededRng(seed)));
      }
    }
  });

  it('normal prefers the number on its nearest-complete line', () => {
    // Identity board, 1,2,3 called (row 0 has 3 marks) and 7 (col 2 shares 3): 4 or 5 push row 0 to 4.
    const n = chooseCall({ selfId: 'me', layout: IDENTITY, called: [1, 2, 3, 12] }, 'normal', seededRng(5));
    expect([4, 5]).toContain(n);
  });

  it('is deterministic for a given seed', () => {
    const play = (seed: number) => {
      const rng = seededRng(seed);
      const result = simulateGame([{ kind: 'bot', level: 'hard' }, { kind: 'bot', level: 'normal' }, { kind: 'lazy' }, { kind: 'random' }], rng);
      return JSON.stringify(result);
    };
    expect(play(42)).toBe(play(42));
    expect(play(42)).not.toBe(play(43));
  });
});

describe('hard: opponent modelling', () => {
  // The opponent typed 1..25 in order and has called 1, 2, 3, 4: row 0 of
  // their board is one number (5) from complete. The bot has called 20, 21,
  // 22. Its own board makes 5 the greedy pick: 5 sits on its row 0 (with
  // 20, 21, 22 marked), column 0 (1, 2 marked) and the main diagonal (3).
  const botLayout = [
    5, 20, 21, 22, 23,
    1, 3, 6, 7, 8,
    2, 9, 10, 11, 12,
    13, 14, 15, 16, 17,
    18, 19, 4, 24, 25,
  ];
  const calls = [
    { number: 1, byUserId: 'opp' },
    { number: 20, byUserId: 'me' },
    { number: 2, byUserId: 'opp' },
    { number: 21, byUserId: 'me' },
    { number: 3, byUserId: 'opp' },
    { number: 22, byUserId: 'me' },
    { number: 4, byUserId: 'opp' },
  ];
  const view: BotView = { selfId: 'me', layout: botLayout, called: calls.map((c) => c.number), calls, opponentLines: { opp: 0 } };

  it('normal calls the obvious opponent-completing number', () => {
    for (let seed = 0; seed < 20; seed++) expect(chooseCall(view, 'normal', seededRng(seed))).toBe(5);
  });

  it('believes the opponent likely has a patterned board where 1-4 form a line', () => {
    // Row-major, column-major and both reversals all put 1-5 on one line.
    const w = opponentBeliefs(view).get('opp')!;
    expect(w[0] + w[1] + w[4] + w[5]).toBeGreaterThan(0.5);
    const danger = dangerScores(view, uncalledNumbers(view.called));
    const fiveDanger = danger[uncalledNumbers(view.called).indexOf(5)];
    expect(fiveDanger).toBe(Math.max(...danger));
  });

  it('hard avoids it', () => {
    for (let seed = 0; seed < 20; seed++) expect(chooseCall(view, 'hard', seededRng(seed))).not.toBe(5);
  });

  it('hard plays like normal against an opponent whose calls look random (no signal)', () => {
    const randomish = [
      { number: 17, byUserId: 'opp' },
      { number: 20, byUserId: 'me' },
      { number: 4, byUserId: 'opp' },
      { number: 21, byUserId: 'me' },
      { number: 12, byUserId: 'opp' },
      { number: 22, byUserId: 'me' },
      { number: 9, byUserId: 'opp' },
    ];
    const v: BotView = { selfId: 'me', layout: botLayout, called: randomish.map((c) => c.number), calls: randomish };
    for (let seed = 0; seed < 20; seed++) {
      expect(chooseCall(v, 'hard', seededRng(seed))).toBe(chooseCall(v, 'normal', seededRng(seed)));
    }
  });

  it('a public line count that contradicts a board guess rules it out', () => {
    // Row-major predicts 0 lines for the opponent; claiming 1 rules out every patterned board here.
    const contradicted = opponentBeliefs({ ...view, opponentLines: { opp: 1 } }).get('opp')!;
    expect(contradicted.every((w) => w === 0)).toBe(true);
  });
});
