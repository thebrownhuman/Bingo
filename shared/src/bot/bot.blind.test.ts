import { describe, expect, it } from 'vitest';
import { countCompletedLines } from '../game/board.util';
import { BotView, CallEntry, LEVELS, chooseCall, chooseLayout, opponentBeliefs, patternedBoards, seededRng, uncalledNumbers } from './bot.strategy';

/**
 * Blind mode: a bot's view (its seat's public state) carries null for every
 * line count the room hides from that seat. Every level must still play,
 * using only what a person in the seat would see.
 */

/** A clock that never moves, so lethal's time budget never cuts sampling short (deterministic). */
const frozen = { now: () => 0 };

/** The view `self` gets in a Blind game: its own count, null for the rest. */
function blindView(self: string, layouts: Record<string, readonly number[]>, calls: readonly CallEntry[]): BotView {
  const called = calls.map((c) => c.number);
  return {
    yourLayout: layouts[self],
    calledNumbers: called,
    calls,
    players: Object.keys(layouts).map((userId) => ({
      userId,
      linesCompleted: userId === self ? countCompletedLines(layouts[userId], called) : null,
      quit: false,
    })),
  };
}

describe('bots in a Blind game', () => {
  for (const size of [5, 6] as const) {
    for (const level of LEVELS) {
      it(`${level} plays a whole ${size}x${size} game seeing only its own count`, () => {
        for (let game = 0; game < 2; game++) {
          const rng = seededRng(100 * size + 10 * game + LEVELS.indexOf(level));
          const ids = ['b1', 'b2', 'b3'];
          const layouts = Object.fromEntries(ids.map((id) => [id, chooseLayout(rng, 'random', size)]));
          const calls: CallEntry[] = [];
          const won = () => ids.some((id) => countCompletedLines(layouts[id], calls.map((c) => c.number)) >= size);
          for (let turn = 0; !won(); turn++) {
            const self = ids[turn % ids.length];
            const view = blindView(self, layouts, calls);
            const n = chooseCall(view, self, level, rng, frozen);
            expect(uncalledNumbers(view.calledNumbers, size)).toContain(n);
            calls.push({ number: n, byUserId: self });
          }
          expect(calls.length).toBeLessThanOrEqual(size * size);
        }
      });
    }
  }

  it('hard: a hidden count rules no board out (a wrong shown one would)', () => {
    // "o" typed 1..25 in order and chased the top row: 1, 2, 3, 4 (no line yet).
    const [identity] = patternedBoards(5);
    const me = chooseLayout(seededRng(3), 'random', 5);
    const calls: CallEntry[] = [
      { number: 1, byUserId: 'o' },
      { number: 20, byUserId: 'me' },
      { number: 2, byUserId: 'o' },
      { number: 21, byUserId: 'me' },
      { number: 3, byUserId: 'o' },
      { number: 22, byUserId: 'me' },
      { number: 4, byUserId: 'o' },
    ];
    const called = calls.map((c) => c.number);
    expect(countCompletedLines(identity, called)).toBe(0);
    const base: BotView = { yourLayout: me, calledNumbers: called, calls, players: [] };
    const withCount = (lines: number | null): BotView => ({
      ...base,
      players: [
        { userId: 'me', linesCompleted: countCompletedLines(me, called), quit: false },
        { userId: 'o', linesCompleted: lines, quit: false },
      ],
    });
    const hidden = opponentBeliefs(withCount(null), 'me').get('o')!;
    const shown = opponentBeliefs(withCount(0), 'me').get('o')!;
    const impossible = opponentBeliefs(withCount(3), 'me').get('o')!;
    // No typed board has a line after four calls, so the true count (0) rules none out: hidden reads
    // exactly like shown, with the in-order board the favourite. A count of 3 fits no typed board at all.
    expect(hidden).toEqual(shown);
    expect(hidden[0]).toBeGreaterThan(0.1);
    expect(hidden[0]).toBe(Math.max(...hidden));
    expect(impossible.every((w) => w === 0)).toBe(true);
  });

  it('lethal is deterministic with hidden counts, like with shown ones', () => {
    const rng = seededRng(9);
    const layouts = { me: chooseLayout(rng, 'random', 5), o1: chooseLayout(rng, 'random', 5), o2: chooseLayout(rng, 'random', 5) };
    const calls: CallEntry[] = [3, 17, 9, 22, 5, 11, 14, 1].map((number, i) => ({ number, byUserId: ['me', 'o1', 'o2'][i % 3] }));
    const view = blindView('me', layouts, calls);
    expect(chooseCall(view, 'me', 'lethal', seededRng(4), frozen)).toBe(chooseCall(view, 'me', 'lethal', seededRng(4), frozen));
  });
});
