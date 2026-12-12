import { describe, expect, it } from 'vitest';
import { seededRng, shuffleWith } from '../bot/bot.strategy';
import { countCompletedLines } from '../game/board.util';
import type { BotLevel, PartyState, PlayerState } from '../types';
import { AVOID_CAP, SuggestSeat, computeSuggestion, suggestionFor } from './godSuggest';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/**
 * On the identity board these calls make rows 1-3 and column 4 (four lines);
 * 25 then completes column 5 and the main diagonal (two lines), 17 column 2
 * (one line): both win, 25 by more.
 */
const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
/** The uncalled numbers on both diagonals: no line at all with CALLED, though most numbers left would finish one. */
const NO_LINES = (() => {
  const uncalled = IDENTITY.filter((n) => !CALLED.includes(n));
  const cells = [0, 6, 12, 18, 24, 4];
  const layout: number[] = Array(25).fill(0);
  cells.forEach((cell, i) => (layout[cell] = uncalled[i]));
  const rest = [...CALLED];
  for (let i = 0; i < 25; i++) if (!cells.includes(i)) layout[i] = rest.shift()!;
  return layout;
})();

const calls = (numbers: readonly number[], ids: readonly string[]) => numbers.map((number, i) => ({ number, byUserId: ids[i % ids.length], auto: false }));
const seat = (userId: string, layout: readonly number[], bot: BotLevel | null = null): SuggestSeat => ({ userId, layout, bot });
const swap = (layout: readonly number[], a: number, b: number) => {
  const out = [...layout];
  const i = out.indexOf(a);
  const j = out.indexOf(b);
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

describe('computeSuggestion', () => {
  it('takes an immediate win', () => {
    expect(countCompletedLines(NO_LINES, CALLED)).toBe(0);
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: calls(CALLED, ['h', 'o']) });
    expect(s.best).toBe(25);
    expect(s.avoid).not.toContain(25);
  });

  it('puts a number that wins for an opponent in avoid, and never suggests it', () => {
    for (const bot of [null, 'easy', 'normal', 'hard'] as const) {
      const s = computeSuggestion({ holderId: 'h', seats: [seat('h', NO_LINES), seat('o', IDENTITY, bot)], calls: calls(CALLED, ['h', 'o']) });
      expect(s.avoid[0]).toBe(25);
      expect(s.best).not.toBe(25);
      expect(s.best).not.toBeNull();
    }
  });

  it('a number that wins for the holder and an opponent is a co-win: suggested when no solo win exists, never avoided', () => {
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', IDENTITY)], calls: calls(CALLED, ['h', 'o']) });
    expect(s.best).toBe(25);
    expect(s.avoid).not.toContain(25);
  });

  it('prefers a solo win over a co-win', () => {
    // With 21 called too, 16 (column 1), 17 and 25 all win on the identity board.
    const called = [...CALLED, 21];
    // The opponent's 16 and 23 trade places: 17 and 25 still win for them, 16 gives them nothing.
    const opponent = swap(IDENTITY, 16, 23);
    expect(countCompletedLines(opponent, [...called, 16])).toBe(4);
    expect(countCompletedLines(opponent, [...called, 25])).toBe(6);
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', opponent)], calls: calls(called, ['h', 'o']) });
    expect(s.best).toBe(16);
    expect(s.avoid).not.toContain(25);
  });

  it('avoid: every number that hands someone else the win, then numbers that only feed others a line, capped', () => {
    const rng = seededRng(3);
    let fed = 0;
    for (let trial = 0; trial < 60; trial++) {
      const ids = ['h', 'a', 'b'];
      const layouts = ids.map(() => shuffleWith(IDENTITY, rng));
      const called = shuffleWith(IDENTITY, rng).slice(0, 8 + (trial % 12));
      if (layouts.some((l) => countCompletedLines(l, called) >= 5)) continue;
      const s = computeSuggestion({ holderId: 'h', seats: ids.map((id, i) => seat(id, layouts[i])), calls: calls(called, ids) });
      const linesFor = (layout: number[], n: number) => countCompletedLines(layout, [...called, n]) - countCompletedLines(layout, called);
      const winsFor = (layout: number[], n: number) => countCompletedLines(layout, [...called, n]) >= 5;
      const uncalled = IDENTITY.filter((n) => !called.includes(n));
      const handing = uncalled.filter((n) => !winsFor(layouts[0], n) && layouts.slice(1).some((l) => winsFor(l, n)) && n !== s.best);
      expect(s.avoid.slice(0, handing.length).sort((x, y) => x - y)).toEqual(handing);
      const rest = s.avoid.slice(handing.length);
      for (const n of rest) {
        expect(linesFor(layouts[0], n)).toBe(0);
        expect(layouts.slice(1).some((l) => linesFor(l, n) > 0)).toBe(true);
      }
      fed += rest.length;
      expect(s.avoid.length).toBeLessThanOrEqual(Math.max(AVOID_CAP, handing.length));
      expect(new Set(s.avoid).size).toBe(s.avoid.length);
      expect(s.avoid).not.toContain(s.best);
    }
    expect(fed).toBeGreaterThan(0);
  });

  it('returns nothing to call when the numbers have run out, and copes with a holder not seated', () => {
    expect(computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: calls(IDENTITY, ['h', 'o']) })).toEqual({ best: null, avoid: [] });
    expect(computeSuggestion({ holderId: 'x', seats: [seat('h', IDENTITY)], calls: [] })).toEqual({ best: null, avoid: [] });
  });

  it('only ever returns the two number fields', () => {
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: calls([1, 2, 3], ['h', 'o']) });
    expect(Object.keys(s).sort()).toEqual(['avoid', 'best']);
    for (const n of [s.best, ...s.avoid]) expect(Number.isInteger(n)).toBe(true);
  });

  it('on random positions with a hard bot and a person: wins when it can, never hands someone else the win while a safe number is left', () => {
    const rng = seededRng(7);
    for (let trial = 0; trial < 30; trial++) {
      const layouts = [shuffleWith(IDENTITY, rng), shuffleWith(IDENTITY, rng), shuffleWith(IDENTITY, rng)];
      const called = shuffleWith(IDENTITY, rng).slice(0, 10 + (trial % 10));
      const ids = ['h', 'a', 'b'];
      const s = computeSuggestion({ holderId: 'h', seats: ids.map((id, i) => seat(id, layouts[i], i === 1 ? 'hard' : null)), calls: calls(called, ids) });
      expect(s.best).not.toBeNull();
      expect(called).not.toContain(s.best);
      for (const n of s.avoid) expect(called).not.toContain(n);
      // If any number wins for the holder, the suggestion wins.
      const holderWins = IDENTITY.filter((n) => !called.includes(n) && countCompletedLines(layouts[0], [...called, n]) >= 5);
      if (holderWins.length > 0) expect(countCompletedLines(layouts[0], [...called, s.best!])).toBeGreaterThanOrEqual(5);
      // Otherwise it never hands someone else the win while a safe number exists.
      else {
        const safe = IDENTITY.filter((n) => !called.includes(n) && layouts.slice(1).every((l) => countCompletedLines(l, [...called, n]) < 5));
        if (safe.length > 0) expect(safe).toContain(s.best);
      }
    }
  });

  it('stays well under 20 ms for a full room of hard bots', () => {
    const rng = seededRng(42);
    const ids = Array.from({ length: 8 }, (_, i) => (i === 0 ? 'h' : `bot-${i}`));
    const timings: number[] = [];
    for (let trial = 0; trial < 40; trial++) {
      const seats = ids.map((id, i) => seat(id, shuffleWith(IDENTITY, rng), i === 0 ? null : 'hard'));
      const called = shuffleWith(IDENTITY, rng).slice(0, 4 + (trial % 14));
      const started = performance.now();
      computeSuggestion({ holderId: 'h', seats, calls: calls(called, ids) });
      timings.push(performance.now() - started);
    }
    timings.sort((a, b) => a - b);
    const median = timings[Math.floor(timings.length / 2)];
    const worst = timings[timings.length - 1];
    console.log(`computeSuggestion, 8 seats, 7 hard bots: median ${median.toFixed(2)} ms, worst ${worst.toFixed(2)} ms`);
    // The time budget bounds the lookahead at 15 ms; leave slack for a slow CI box.
    expect(median).toBeLessThan(20);
  });
});

describe('suggestionFor (per-room cache)', () => {
  const player = (userId: string, layout: number[], bot: BotLevel | null = null): PlayerState => ({
    userId,
    displayName: userId,
    role: 'player',
    layout,
    ready: true,
    connected: true,
    disconnectedAt: null,
    lastSeenAt: 0,
    linesCompleted: 0,
    quit: false,
    guest: false,
    bot: bot ? { level: bot } : null,
    deviceKey: null,
    away: false,
  });
  const party = (players: PlayerState[], called: number[]): PartyState =>
    ({
      roomCode: 'ABCD',
      players: new Map(players.map((p) => [p.userId, p])),
      turnOrder: players.map((p) => p.userId),
      currentTurnIndex: 0,
      calledNumbers: called,
      calls: called.map((number, i) => ({ number, byUserId: players[i % players.length].userId, auto: false, at: i })),
      status: 'in_progress',
    }) as unknown as PartyState;

  it('recomputes when the holder swaps, a number is called, or a player quits; returns copies', () => {
    const holder = player('h', [...IDENTITY]);
    const opponent = player('o', [...NO_LINES]);
    const room = party([holder, opponent], [...CALLED]);
    const first = suggestionFor(room, 'h');
    expect(first.best).toBe(25);
    first.avoid.push(99);
    expect(suggestionFor(room, 'h').avoid).not.toContain(99);

    // The holder's board changes (a swap): 25 no longer wins for them, it wins for nobody.
    holder.layout = [...NO_LINES];
    opponent.layout = [...IDENTITY];
    expect(suggestionFor(room, 'h').avoid[0]).toBe(25);

    // The opponent quits: nobody left to feed.
    opponent.quit = true;
    room.turnOrder = ['h'];
    expect(suggestionFor(room, 'h').avoid).toEqual([]);
  });

  it('a quit player is never modelled, and their board never counts', () => {
    const holder = player('h', [...NO_LINES]);
    const quitter = player('q', [...IDENTITY]);
    quitter.quit = true;
    const other = player('o', [...NO_LINES]);
    const room = party([holder, quitter, other], [...CALLED]);
    room.turnOrder = ['h', 'o'];
    expect(suggestionFor(room, 'h').avoid).not.toContain(25);
  });
});
