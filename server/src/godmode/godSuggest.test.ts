import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseCall, seededRng, shuffleWith } from '../bot/bot.strategy';
import { countCompletedLines } from '../game/board.util';
import type { BotLevel, PartyState, PlayerState } from '../types';
import {
  AVOID_CAP,
  Suggestion,
  SuggestSeat,
  computeSuggestion,
  setSearchRunner,
  setSuggestionReadyListener,
  settleSuggestions,
  suggestionFor,
  toSuggestion,
} from './godSuggest';
import { decisive, searchSuggestion } from './godSearch';
import type { SearchRunner } from './godSuggestPool';

// The real bot strategy, watched: the time-budget test counts modelled bot calls.
vi.mock('../bot/bot.strategy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../bot/bot.strategy')>();
  return { ...actual, chooseCall: vi.fn(actual.chooseCall) };
});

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

  it('checks the time budget before every modelled call, even inside one round', () => {
    const rng = seededRng(7);
    const ids = Array.from({ length: 8 }, (_, i) => (i === 0 ? 'h' : `bot-${i}`));
    const seats = ids.map((id, i) => seat(id, shuffleWith(IDENTITY, rng), i === 0 ? null : 'hard'));
    const called = shuffleWith(IDENTITY, rng).slice(0, 6);
    const input = { holderId: 'h', seats, calls: calls(called, ids) };
    const full = computeSuggestion(input, () => 0);
    expect(full.best).not.toBeNull();

    // A clock that passes the budget right after the first bot's call: the
    // round stops there, the position reached is scored, and nothing more runs.
    vi.mocked(chooseCall).mockClear();
    let reads = 0;
    const s = computeSuggestion(input, () => (reads++ < 2 ? 0 : 1_000));
    expect(vi.mocked(chooseCall)).toHaveBeenCalledTimes(1);
    expect(s.best).not.toBeNull();
    expect(called).not.toContain(s.best);
    expect(s.avoid).not.toContain(s.best);
  });

  it('models any bot level other than easy and normal as hard', () => {
    const rng = seededRng(11);
    for (let trial = 0; trial < 20; trial++) {
      const layouts = [0, 1, 2].map(() => shuffleWith(IDENTITY, rng));
      const called = shuffleWith(IDENTITY, rng).slice(0, 5 + trial);
      const withLevel = (level: BotLevel) => ({
        holderId: 'h',
        seats: [seat('h', layouts[0]), seat('b1', layouts[1], level), seat('b2', layouts[2], level)],
        calls: calls(called, ['h', 'b1', 'b2']),
      });
      vi.mocked(chooseCall).mockClear();
      const slower = computeSuggestion(withLevel('lethal' as BotLevel), () => 0);
      for (const call of vi.mocked(chooseCall).mock.calls) expect(call[2]).toBe('hard');
      expect(slower).toEqual(computeSuggestion(withLevel('hard'), () => 0));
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

describe('suggestionFor (per-room cache, searches off the event loop)', () => {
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
  /** Deterministic stand-in for the worker pool: the same search, in-process, with a fixed effort. */
  const OPTS = { budgetMs: Infinity, maxRollouts: 400 };
  const inProcess = vi.fn<SearchRunner>(async (input) => searchSuggestion(input, OPTS));
  /** The search's answer for this room, as the holder would get it. */
  const direct = (room: PartyState, holderId: string): Suggestion => {
    const seats = room.turnOrder.map((id) => room.players.get(id)!).filter((p) => !p.quit);
    const input = {
      holderId,
      seats: seats.map((p) => ({ userId: p.userId, layout: p.layout, model: p.bot ? p.bot.level : ('human' as const) })),
      calls: room.calls,
      swaps: room.players.get(holderId)!.godModeOn === true,
    };
    return toSuggestion(decisive(input) ?? searchSuggestion(input, OPTS));
  };
  const ready = vi.fn();
  /** A few calls in: nothing decisive, so it takes a search. */
  const EARLY = [3, 11, 19, 24];

  beforeEach(() => {
    inProcess.mockClear();
    ready.mockClear();
    setSearchRunner(inProcess);
    setSuggestionReadyListener(ready);
  });
  afterEach(async () => {
    await settleSuggestions();
    setSearchRunner(null);
    setSuggestionReadyListener(null);
  });

  it('answers a win at once, on this thread', () => {
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...CALLED]);
    expect(suggestionFor(room, 'h')).toEqual({ best: 25, avoid: [], winPercent: 100 });
    expect(inProcess).not.toHaveBeenCalled();
  });

  it('answers a shared win at once too, as a sure win: 100%', () => {
    const room = party([player('h', [...IDENTITY]), player('o', [...IDENTITY])], [...CALLED]);
    const s = suggestionFor(room, 'h');
    expect([17, 25]).toContain(s.best);
    expect(s.winPercent).toBe(100);
    expect(s.avoid).not.toContain(s.best);
    expect(inProcess).not.toHaveBeenCalled();
  });

  it('searches anything else on the runner: empty meanwhile, then the holder is told, then cached copies', async () => {
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...EARLY]);
    expect(suggestionFor(room, 'h')).toEqual({ best: null, avoid: [] });
    expect(suggestionFor(room, 'h')).toEqual({ best: null, avoid: [] });
    expect(inProcess).toHaveBeenCalledTimes(1);
    await settleSuggestions();
    expect(ready).toHaveBeenCalledTimes(1);
    expect(ready).toHaveBeenCalledWith(room, 'h');
    const first = suggestionFor(room, 'h');
    expect(first).toEqual(direct(room, 'h'));
    expect(first.best).not.toBeNull();
    first.avoid.push(99);
    expect(suggestionFor(room, 'h').avoid).not.toContain(99);
    expect(inProcess).toHaveBeenCalledTimes(1);
  });

  it('recomputes when the holder swaps, a number is called, or a player quits', async () => {
    const holder = player('h', [...IDENTITY]);
    const opponent = player('o', [...NO_LINES]);
    const room = party([holder, opponent], [...CALLED]);
    expect(suggestionFor(room, 'h').best).toBe(25);

    // The holder's board changes (a swap): 25 no longer wins for them, it wins for the opponent.
    holder.layout = [...NO_LINES];
    opponent.layout = [...IDENTITY];
    suggestionFor(room, 'h');
    await settleSuggestions();
    const handed = suggestionFor(room, 'h');
    expect(handed.avoid).toEqual(expect.arrayContaining([17, 25]));
    expect([17, 25]).not.toContain(handed.best);

    // A call: worked out afresh.
    room.calls = [...room.calls, { number: 16, byUserId: 'h', auto: false }] as PartyState['calls'];
    suggestionFor(room, 'h');
    await settleSuggestions();
    expect(suggestionFor(room, 'h')).toEqual(direct(room, 'h'));

    // The opponent quits: nobody left to feed.
    opponent.quit = true;
    room.turnOrder = ['h'];
    suggestionFor(room, 'h');
    await settleSuggestions();
    expect(suggestionFor(room, 'h').avoid).toEqual([]);
  });

  it("a new game in the same room never reuses the last game's suggestion", async () => {
    const holder = player('h', [...IDENTITY]);
    const room = party([holder, player('o', [...NO_LINES])], [...CALLED]);
    expect(suggestionFor(room, 'h').best).toBe(25);

    // Play again with the same boards, seats and turn, and as many calls as before, but other numbers.
    const other = IDENTITY.slice(0, CALLED.length);
    room.calls = other.map((number, i) => ({ number, byUserId: i % 2 ? 'o' : 'h', auto: false, at: i }));
    room.calledNumbers = [...other];
    const fresh = direct(room, 'h');
    expect(fresh.best).not.toBe(25);
    suggestionFor(room, 'h');
    await settleSuggestions();
    expect(suggestionFor(room, 'h')).toEqual(fresh);
  });

  it("is empty off the holder's turn, with nothing worked out", () => {
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...EARLY]);
    room.currentTurnIndex = 1;
    expect(suggestionFor(room, 'h')).toEqual({ best: null, avoid: [] });
    expect(inProcess).not.toHaveBeenCalled();
  });

  it('a quit player is never modelled, and their board never counts', async () => {
    const quitter = player('q', [...IDENTITY]);
    quitter.quit = true;
    const room = party([player('h', [...NO_LINES]), quitter, player('o', [...NO_LINES])], [...CALLED]);
    room.turnOrder = ['h', 'o'];
    suggestionFor(room, 'h');
    await settleSuggestions();
    expect(suggestionFor(room, 'h').avoid).not.toContain(25);
    expect(inProcess.mock.calls[0][0].seats.map((s) => s.userId)).toEqual(['h', 'o']);
  });

  it('drops an answer for a position that moved on, and tells nobody', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setSearchRunner(async (input, opts, isStale) => {
      await gate;
      expect(isStale()).toBe(true);
      return searchSuggestion(input, OPTS);
    });
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...EARLY]);
    suggestionFor(room, 'h');
    // The holder calls before the answer comes: their turn is over.
    room.calls = [...room.calls, { number: 7, byUserId: 'h', auto: false }] as PartyState['calls'];
    room.currentTurnIndex = 1;
    expect(suggestionFor(room, 'h')).toEqual({ best: null, avoid: [] });
    release();
    await settleSuggestions();
    expect(ready).not.toHaveBeenCalled();
  });

  it('a failed or timed-out search falls back to the old engine, and the holder is told', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setSearchRunner(() => Promise.reject(new Error('search timed out after 2000 ms')));
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...EARLY]);
    expect(suggestionFor(room, 'h')).toEqual({ best: null, avoid: [] });
    await settleSuggestions();
    expect(ready).toHaveBeenCalledTimes(1);
    const old = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: room.calls });
    expect(suggestionFor(room, 'h')).toEqual(old);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a runner that cannot even start falls back to the old engine at once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setSearchRunner(() => {
      throw new Error('no workers');
    });
    const room = party([player('h', [...IDENTITY]), player('o', [...NO_LINES])], [...EARLY]);
    const old = computeSuggestion({ holderId: 'h', seats: [seat('h', IDENTITY), seat('o', NO_LINES)], calls: room.calls });
    expect(suggestionFor(room, 'h')).toEqual(old);
    warn.mockRestore();
  });

  it('offers a swap only with the swap switch on', () => {
    // Both boards win together on 17 and 25: no call wins alone, but one swap does.
    const holder = player('h', [...IDENTITY]);
    const room = party([holder, player('o', [...IDENTITY])], [...CALLED]);
    const plain = suggestionFor(room, 'h');
    expect(plain.swap).toBeUndefined();
    expect([17, 25]).toContain(plain.best);

    holder.godModeOn = true;
    const tip = suggestionFor(room, 'h');
    expect(tip.best).toBeNull();
    expect(tip.swap).toEqual({ a: expect.any(Number), b: expect.any(Number), left: 1, wins: true });
    const { a, b } = tip.swap!;
    expect(countCompletedLines(holder.layout, CALLED)).toBe(4);
    expect(countCompletedLines(swap(holder.layout as number[], holder.layout[a]!, holder.layout[b]!), CALLED)).toBeGreaterThanOrEqual(5);
  });

  it('carries only numbers: no board, model or player detail', async () => {
    const holder = player('h', [...IDENTITY]);
    holder.godModeOn = true;
    const others = [player('o', [...NO_LINES], 'lethal'), player('p', shuffleWith([...IDENTITY], seededRng(5)))];
    const room = party([holder, ...others], [...EARLY]);
    const payloads: Suggestion[] = [suggestionFor(room, 'h')];
    await settleSuggestions();
    payloads.push(suggestionFor(room, 'h'));
    room.calls = calls(CALLED, ['h', 'o', 'p']) as PartyState['calls'];
    payloads.push(suggestionFor(room, 'h'));
    await settleSuggestions();
    payloads.push(suggestionFor(room, 'h'));
    for (const s of payloads) {
      for (const key of Object.keys(s)) expect(['best', 'avoid', 'winPercent', 'gainPercent', 'swap']).toContain(key);
      expect(s.best === null || (Number.isInteger(s.best) && s.best >= 1 && s.best <= 25)).toBe(true);
      for (const n of s.avoid) expect(Number.isInteger(n) && n >= 1 && n <= 25).toBe(true);
      if (s.winPercent !== undefined) expect(Number.isInteger(s.winPercent) && s.winPercent >= 0 && s.winPercent <= 100).toBe(true);
      if (s.gainPercent !== undefined) expect(Number.isInteger(s.gainPercent) && s.gainPercent >= 0 && s.gainPercent <= 100 && s.winPercent !== undefined).toBe(true);
      if (s.swap) {
        expect(Object.keys(s.swap).sort()).toEqual(['a', 'b', 'left', 'wins']);
        expect(typeof s.swap.wins).toBe('boolean');
        for (const c of [s.swap.a, s.swap.b]) expect(Number.isInteger(c) && c >= 0 && c <= 24).toBe(true);
      }
      expect(JSON.stringify(s)).not.toMatch(/lethal|human|"o"|"p"|layout|model/);
    }
  });
});

describe('6x6 boards', () => {
  const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);
  /** Rows 0-3 and column 0 on the identity board: 5 lines, and 26 (the anti-diagonal) makes the 6th. */
  const CALLED36 = [...ID36.slice(0, 25), 31];

  it('computeSuggestion takes the 6th line', () => {
    const other = [...ID36].reverse();
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', ID36), seat('o', other)], calls: calls(CALLED36, ['h', 'o']) });
    expect(s.best).toBe(26);
    expect(s.avoid).not.toContain(26);
  });

  it('computeSuggestion avoids a number that hands someone else 6 lines', () => {
    // The opponent has the identity board; the holder's is shuffled, with no win of its own on any call.
    const left = ID36.filter((n) => !CALLED36.includes(n));
    let seed = 0;
    let holder = shuffleWith(ID36, seededRng(seed));
    while (left.some((n) => countCompletedLines(holder, [...CALLED36, n]) >= 6)) holder = shuffleWith(ID36, seededRng(++seed));
    const s = computeSuggestion({ holderId: 'h', seats: [seat('h', holder), seat('o', ID36)], calls: calls(CALLED36, ['h', 'o']) });
    expect(s.avoid).toContain(26);
    expect(s.best).not.toBe(26);
    expect(s.best).toBeGreaterThanOrEqual(1);
    expect(s.best).toBeLessThanOrEqual(36);
  });

  it('suggestionFor searches a 6x6 game on the runner too: a win chance, numbers 1-36, swap cells 0-35', async () => {
    const runner = vi.fn<SearchRunner>(async (input) => searchSuggestion(input, { budgetMs: Infinity, maxRollouts: 300 }));
    setSearchRunner(runner);
    try {
      const player = (userId: string, layout: number[], godModeOn = false): PlayerState =>
        ({ userId, displayName: userId, layout, quit: false, bot: null, godModeOn }) as unknown as PlayerState;
      const room = (called: number[], godModeOn = false, other = shuffleWith(ID36, seededRng(3))): PartyState =>
        ({
          roomCode: 'SIX6',
          players: new Map([['h', player('h', [...ID36], godModeOn)], ['o', player('o', other)]]),
          turnOrder: ['h', 'o'],
          currentTurnIndex: 0,
          calledNumbers: called,
          calls: calls(called, ['h', 'o']).map((c, i) => ({ ...c, at: i })),
          status: 'in_progress',
        }) as unknown as PartyState;
      expect(suggestionFor(room(CALLED36), 'h')).toEqual({ best: 26, avoid: [], winPercent: 100 });
      expect(runner).not.toHaveBeenCalled();
      // Late enough for the exact endgame: a win chance.
      const late = room(ID36.filter((n) => ![26, 27, 28, 29, 30, 32, 33, 34, 35, 36, 6, 12, 18].includes(n)).slice(0, 22));
      expect(suggestionFor(late, 'h')).toEqual({ best: null, avoid: [] });
      await settleSuggestions();
      const s = suggestionFor(late, 'h');
      expect(runner).toHaveBeenCalledTimes(1);
      expect(s.best! >= 1 && s.best! <= 36).toBe(true);
      expect(s.winPercent).toEqual(expect.any(Number));
      // A swap tip with God mode on, in cells 0-35: the same board across the table, so 26 wins only together.
      const tip = suggestionFor(room([...CALLED36, 36], true, [...ID36]), 'h');
      expect(tip.swap).toEqual({ a: expect.any(Number), b: expect.any(Number), left: 1, wins: true });
      for (const c of [tip.swap!.a, tip.swap!.b]) expect(c >= 0 && c <= 35).toBe(true);
    } finally {
      await settleSuggestions();
      setSearchRunner(null);
    }
  });

  it('a teams game: the holder\'s teammate is flagged for the search, an opponent is not', async () => {
    const runner = vi.fn<SearchRunner>(async (input) => searchSuggestion(input, { budgetMs: Infinity, maxRollouts: 100 }));
    setSearchRunner(runner);
    try {
      const player = (userId: string, team: 'red' | 'blue'): PlayerState =>
        ({ userId, displayName: userId, layout: shuffleWith(ID36, seededRng(userId.charCodeAt(0))), quit: false, bot: null, team }) as unknown as PlayerState;
      const room = {
        roomCode: 'TEAM',
        teams: true,
        players: new Map([['h', player('h', 'red')], ['o', player('o', 'blue')], ['m', player('m', 'red')], ['p', player('p', 'blue')]]),
        turnOrder: ['h', 'o', 'm', 'p'],
        currentTurnIndex: 0,
        calledNumbers: [3, 11, 19, 30],
        calls: calls([3, 11, 19, 30], ['h', 'o', 'm', 'p']).map((c, i) => ({ ...c, at: i })),
        status: 'in_progress',
      } as unknown as PartyState;
      suggestionFor(room, 'h');
      await settleSuggestions();
      const seats = runner.mock.calls[0][0].seats;
      expect(seats.filter((s) => s.teammate).map((s) => s.userId)).toEqual(['m']);
    } finally {
      await settleSuggestions();
      setSearchRunner(null);
    }
  });
});
