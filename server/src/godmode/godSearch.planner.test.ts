/**
 * The swap planner (godSearch.ts `decisiveAt` / `stageStep`) and the swap
 * budget it is given (godSuggest.ts `swapMaxFor`), plus the truer seat
 * models (`fitHuman`'s patterned-board prior and greedy-caller strength).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chooseCall, patternedBoards, seededRng, shuffleWith } from '../bot/bot.strategy';
import { boardSpec, countCompletedLines } from '../game/board.util';
import type { BoardSize, PartyState, PlayerState } from '../types';
import {
  GREEDY_PRIOR_STRENGTH,
  HUMAN_MODEL,
  PATTERNED_MODEL,
  SearchInput,
  SearchSeat,
  SeatModel,
  _geo,
  decisive,
  fitHuman,
  isPatterned,
  searchSuggestion,
} from './godSearch';
import { OFF_TURN_WINDOW_SECONDS, SWAP_TAP_SECONDS, TURN_MARGIN_SECONDS, suggestionFor, swapMaxFor } from './godSuggest';
import { SWAP_BURST, SWAP_PER_SEC, swapLimiter } from './swapLimit';

const numbers = (size: BoardSize) => Array.from({ length: boardSpec(size).max }, (_, i) => i + 1);
const seat = (userId: string, layout: readonly number[], model: SeatModel = 'human'): SearchSeat => ({ userId, layout, model });
const callsOf = (called: readonly number[], ids: readonly string[]) => called.map((number, i) => ({ number, byUserId: ids[i % ids.length] }));
const swapIn = (layout: number[], a: number, b: number) => ([layout[a], layout[b]] = [layout[b], layout[a]]);
const linesAfter = (layout: readonly number[], called: readonly number[]) => countCompletedLines(layout, called);
const FAST = { budgetMs: Infinity, maxRollouts: 200 };

/** A random position: the holder and `rivals` others on random boards, `called` numbers called. */
function position(size: BoardSize, rivals: number, called: number, seed: number) {
  const rng = seededRng(seed);
  const all = numbers(size);
  const ids = ['h', ...Array.from({ length: rivals }, (_, i) => `o${i}`)];
  const layouts = ids.map(() => shuffleWith(all, rng));
  const calledNumbers = shuffleWith(all, rng).slice(0, called);
  return { ids, layouts, called: calledNumbers };
}

/** Every rival board still short of a win after these calls (a usable position). */
const open = (p: ReturnType<typeof position>, size: BoardSize) => p.layouts.every((l) => linesAfter(l, p.called) < boardSpec(size).linesToWin);

/** Marks of the holder on `layout` as a cell set, and whether one smallest line set holds them all. */
function onASmallestSet(size: BoardSize, layout: readonly number[], called: readonly number[]): boolean {
  const g = _geo(size);
  const marked = new Set(called);
  let lo = 0;
  let hi = 0;
  layout.forEach((n, c) => {
    if (!marked.has(n)) return;
    if (c < 30) lo |= 1 << c;
    else hi |= 1 << (c - 30);
  });
  for (const c of g.minCombos) if ((lo & ~g.comboLo[c]) === 0 && (hi & ~g.comboHi[c]) === 0) return true;
  return false;
}

describe('smallest line sets', () => {
  it('16 cells on 5x5, 24 on 6x6', () => {
    expect(_geo(5).minUnion).toBe(16);
    expect(_geo(6).minUnion).toBe(24);
    expect(_geo(5).minCombos.length).toBeGreaterThan(0);
    expect(_geo(6).minCombos.length).toBeGreaterThan(0);
  });
});

describe('swap planner on the holder\'s turn', () => {
  for (const size of [5, 6] as const) {
    const k = _geo(size).minUnion;
    it(`${size}x${size}: from ${k - 1} called, a full rearrangement wins on this turn's call, within the swaps allowed`, () => {
      let tried = 0;
      for (let seed = 1; tried < 40; seed++) {
        const p = position(size, 3, k - 1 + (seed % 4), seed);
        if (!open(p, size)) continue;
        tried++;
        const holder = [...p.layouts[0]];
        const input = (): SearchInput => ({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, i === 0 ? holder : p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true, swapMax: 40, stage: true });
        let r = decisive(input())!;
        expect(r).not.toBeNull();
        expect(r.winChance).toBe(1);
        const planned = r.swap?.left ?? 0;
        let made = 0;
        while (r.swap) {
          expect(r.method).toBe('swap');
          expect(r.swap.wins).toBe(true);
          expect(r.swap.left).toBe(planned - made);
          swapIn(holder, r.swap.a, r.swap.b);
          made++;
          r = decisive(input())!;
        }
        expect(made).toBe(planned);
        // The call after the plan wins for the holder and for nobody else.
        expect(r.best).not.toBeNull();
        const after = [...p.called, r.best!];
        expect(linesAfter(holder, after)).toBeGreaterThanOrEqual(boardSpec(size).linesToWin);
        for (const l of p.layouts.slice(1)) expect(linesAfter(l, after)).toBeLessThan(boardSpec(size).linesToWin);
      }
    });
  }

  it('picks the fewest swaps: never more than the old 3-swap plan when that fits', () => {
    let compared = 0;
    for (let seed = 1; seed < 400; seed++) {
      const p = position(5, 2, 15 + (seed % 6), seed);
      if (!open(p, 5)) continue;
      const base: SearchInput = { holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true };
      const old = decisive(base);
      if (old?.method !== 'swap') continue;
      const full = decisive({ ...base, swapMax: 25, stage: true })!;
      expect(full.method).toBe('swap');
      expect(full.swap!.left).toBeLessThanOrEqual(old.swap!.left);
      compared++;
    }
    expect(compared).toBeGreaterThan(20);
  });

  it('never calls a hole number that completes another board (random crowded tables)', () => {
    let rivalsCould = 0;
    for (let seed = 1; seed < 300; seed++) {
      const p = position(5, 7, 15 + (seed % 7), seed * 7);
      if (!open(p, 5)) continue;
      const r = decisive({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true, swapMax: 25, stage: true });
      const left = numbers(5).filter((n) => !p.called.includes(n));
      if (left.some((n) => p.layouts.slice(1).some((l) => linesAfter(l, [...p.called, n]) >= 5))) rivalsCould++;
      if (r?.method !== 'swap' || r.best === null) continue;
      for (const l of p.layouts.slice(1)) expect(linesAfter(l, [...p.called, r.best])).toBeLessThan(5);
    }
    expect(rivalsCould).toBeGreaterThan(10);
  });

  it('a plan longer than the swaps allowed is not offered as a win', () => {
    for (let seed = 1; seed < 200; seed++) {
      const p = position(5, 2, 15, seed);
      if (!open(p, 5)) continue;
      const base: SearchInput = { holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true, stage: true };
      const full = decisive({ ...base, swapMax: 25 });
      if (full?.method !== 'swap' || full.swap!.left < 3) continue;
      const tight = decisive({ ...base, swapMax: full.swap!.left - 1 });
      expect(tight?.method === 'swap' && tight.swap!.wins ? tight.swap!.left : 0).toBeLessThan(full.swap!.left);
      return;
    }
    throw new Error('no long plan found');
  });
});

describe('off the holder\'s turn', () => {
  it('only swaps that fit the budget, never a number to call', () => {
    let swaps = 0;
    for (let seed = 1; seed < 300; seed++) {
      const p = position(5, 3, 8 + (seed % 14), seed * 3);
      if (!open(p, 5)) continue;
      const max = seed % (SWAP_BURST + 1);
      const r = decisive({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true, swapMax: max, stage: true, onTurn: false, toCall: 'o0' })!;
      expect(r.best).toBeNull();
      expect(r.avoid).toEqual([]);
      if (max === 0) expect(r.swap).toBeNull();
      if (r.swap?.wins) expect(r.swap.left).toBeLessThanOrEqual(max);
      if (r.swap) swaps++;
    }
    expect(swaps).toBeGreaterThan(50);
  });

  it('nothing with the swap switch off', () => {
    const p = position(5, 2, 17, 5);
    const r = decisive({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swapMax: 4, stage: true, onTurn: false });
    expect(r).toMatchObject({ best: null, avoid: [], swap: null });
  });

  for (const size of [5, 6] as const) {
    it(`${size}x${size}: staging keeps every mark on one smallest line set, one swap or none per call, and completes the board the call the set fills`, () => {
      const g = _geo(size);
      const toWin = boardSpec(size).linesToWin;
      for (let seed = 1; seed <= 20; seed++) {
        const p = position(size, 3, 0, seed);
        const holder = [...p.layouts[0]];
        const order = shuffleWith(numbers(size), seededRng(seed + 99));
        const called: number[] = [];
        let completedAt = -1;
        for (const n of order) {
          called.push(n);
          if (linesAfter(holder, called) >= toWin) {
            completedAt = called.length;
            break;
          }
          let made = 0;
          for (;;) {
            const r = decisive({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, i === 0 ? holder : p.layouts[i])), calls: callsOf(called, p.ids), swaps: true, swapMax: SWAP_BURST, stage: true, onTurn: false, toCall: 'o0' })!;
            if (!r.swap) break;
            swapIn(holder, r.swap.a, r.swap.b);
            made++;
            expect(made).toBeLessThanOrEqual(SWAP_BURST);
          }
          // A staging gap needs at most one swap for the call just made (plus one bait swap at the last hole).
          expect(made).toBeLessThanOrEqual(2);
          if (linesAfter(holder, called) >= toWin) {
            // Completed by a swap: wins on the next call.
            completedAt = called.length + 1;
            break;
          }
          if (called.length <= g.minUnion) expect(onASmallestSet(size, holder, called)).toBe(true);
        }
        expect(completedAt).toBeGreaterThanOrEqual(g.minUnion);
        expect(completedAt).toBeLessThanOrEqual(g.minUnion + 1);
      }
    });
  }

  it('baits the last hole with the next caller\'s likeliest call', () => {
    let baited = 0;
    for (let seed = 1; seed < 200 && baited < 10; seed++) {
      const p = position(5, 1, 0, seed);
      const holder = [...p.layouts[0]];
      const called: number[] = [];
      const step = () =>
        decisive({ holderId: 'h', seats: [seat('h', holder), seat('o0', p.layouts[1], 'normal')], calls: callsOf(called, p.ids), swaps: true, swapMax: SWAP_BURST, stage: true, onTurn: false, toCall: 'o0' })!;
      let bait: { a: number; b: number } | null = null;
      // Stage 15 calls; at one hole left, a swap of two unmarked cells is the bait.
      for (const n of shuffleWith(numbers(5), seededRng(seed + 7)).slice(0, 15)) {
        called.push(n);
        for (let i = 0; i < SWAP_BURST; i++) {
          const r = step();
          if (!r.swap) break;
          const marked = new Set(called);
          if (called.length === 15 && !marked.has(holder[r.swap.a]) && !marked.has(holder[r.swap.b])) {
            bait = r.swap;
            break;
          }
          swapIn(holder, r.swap.a, r.swap.b);
        }
      }
      if (!bait || linesAfter(p.layouts[1], called) >= 5) continue;
      swapIn(holder, bait.a, bait.b);
      // The normal bot's greedy pick now completes the holder's board on the spot.
      const view = { yourLayout: p.layouts[1], calledNumbers: called, calls: callsOf(called, p.ids), players: [{ userId: 'o0', linesCompleted: 0, quit: false }, { userId: 'h', linesCompleted: 0, quit: false }] };
      const hits = Array.from({ length: 20 }, (_, i) => chooseCall(view, 'o0', 'normal', seededRng(i + 1))).filter((n) => linesAfter(holder, [...called, n]) >= 5).length;
      expect(hits).toBeGreaterThan(5);
      baited++;
    }
    expect(baited).toBeGreaterThan(3);
  });
});

describe('staging on the holder\'s turn', () => {
  it('the call comes with a staging swap, and is never one that hands a rival the win', () => {
    let staged = 0;
    for (let seed = 1; seed < 60; seed++) {
      const p = position(5, 3, 6 + (seed % 8), seed * 11);
      if (!open(p, 5)) continue;
      const r = searchSuggestion({ holderId: 'h', seats: p.ids.map((id, i) => seat(id, p.layouts[i])), calls: callsOf(p.called, p.ids), swaps: true, swapMax: 20, stage: true }, FAST);
      expect(r.best).not.toBeNull();
      expect(r.winChance).toBeNull();
      if (r.swap) {
        expect(r.swap.wins).toBe(false);
        staged++;
      }
    }
    expect(staged).toBeGreaterThan(10);
  });
});

describe('swapMaxFor (the swap budget)', () => {
  it('off the turn: what the rate limit lets through at once, never more than SWAP_BURST', () => {
    expect(swapMaxFor(false, SWAP_BURST, 30)).toBe(SWAP_BURST);
    expect(swapMaxFor(false, 0, 30)).toBe(Math.floor(SWAP_PER_SEC * OFF_TURN_WINDOW_SECONDS));
    expect(swapMaxFor(false, 1.5, 30)).toBe(Math.min(SWAP_BURST, Math.floor(1.5 + SWAP_PER_SEC * OFF_TURN_WINDOW_SECONDS)));
    for (let t = 0; t <= SWAP_BURST; t += 0.25) expect(swapMaxFor(false, t, 90)).toBeLessThanOrEqual(SWAP_BURST);
  });

  it('on the turn: what the rate limit and the holder\'s pace fit in the turn limit, less a margin', () => {
    // Speed mode's 10 s turn: 7 s of swaps at SWAP_TAP_SECONDS each.
    expect(swapMaxFor(true, SWAP_BURST, 10)).toBe(Math.floor((10 - TURN_MARGIN_SECONDS) / SWAP_TAP_SECONDS));
    expect(swapMaxFor(true, 0, 30)).toBe(Math.floor((30 - TURN_MARGIN_SECONDS) / SWAP_TAP_SECONDS));
    expect(swapMaxFor(true, SWAP_BURST, TURN_MARGIN_SECONDS)).toBe(0);
    // Each swap fits the rate limit too: n swaps need (n - tokens) / SWAP_PER_SEC seconds.
    for (const turn of [10, 15, 30, 60, 90]) {
      const n = swapMaxFor(true, 0, turn);
      expect(n / SWAP_PER_SEC).toBeLessThanOrEqual(turn - TURN_MARGIN_SECONDS);
      expect(n * SWAP_TAP_SECONDS).toBeLessThanOrEqual(turn - TURN_MARGIN_SECONDS);
    }
  });
});

describe('suggestionFor off the holder\'s turn', () => {
  afterEach(() => swapLimiter.clear());
  const player = (userId: string, layout: number[], godModeOn = false): PlayerState =>
    ({ userId, displayName: userId, layout, quit: false, bot: null, godModeOn, godSuggestOn: true }) as unknown as PlayerState;
  const room = (holder: number[], other: number[], called: number[], godModeOn: boolean): PartyState =>
    ({
      roomCode: 'OFFT',
      players: new Map([['h', player('h', holder, godModeOn)], ['o', player('o', other)]]),
      turnOrder: ['h', 'o'],
      currentTurnIndex: 1,
      calledNumbers: called,
      calls: called.map((number, i) => ({ number, byUserId: i % 2 ? 'o' : 'h', auto: false, at: i })),
      status: 'in_progress',
    }) as unknown as PartyState;

  it('swaps on: a swap step and nothing else; swaps off: nothing', () => {
    const p = position(5, 1, 11, 42);
    const on = suggestionFor(room([...p.layouts[0]], p.layouts[1], p.called, true), 'h');
    expect(on.best).toBeNull();
    expect(on.avoid).toEqual([]);
    expect(on.winPercent).toBeUndefined();
    expect(Object.keys(on).sort()).toEqual(on.swap ? ['avoid', 'best', 'swap'] : ['avoid', 'best']);
    expect(suggestionFor(room([...p.layouts[0]], p.layouts[1], p.called, false), 'h')).toEqual({ best: null, avoid: [] });
  });

  it('a completing plan only within the tokens the holder has now', () => {
    // 16 called: completing takes several swaps on a random board.
    let checked = 0;
    for (let seed = 1; seed < 80; seed++) {
      const p = position(5, 1, 16, seed);
      if (!open(p, 5)) continue;
      swapLimiter.clear();
      for (let i = 0; i < SWAP_BURST; i++) swapLimiter.tryTake('h');
      const drained = suggestionFor(room([...p.layouts[0]], p.layouts[1], p.called, true), 'h');
      if (drained.swap?.wins) expect(drained.swap.left).toBeLessThanOrEqual(swapMaxFor(false, swapLimiter.available('h'), 30));
      swapLimiter.clear();
      const full = suggestionFor(room([...p.layouts[0]], p.layouts[1], p.called, true), 'h');
      if (full.swap?.wins) expect(full.swap.left).toBeLessThanOrEqual(SWAP_BURST);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('fitHuman: truer seat models', () => {
  const ID = numbers(5);

  it('isPatterned: boards typed in order, either size', () => {
    for (const size of [5, 6] as const) for (const b of patternedBoards(size)) expect(isPatterned(b)).toBe(true);
    expect(isPatterned(shuffleWith(ID, seededRng(1)))).toBe(false);
    expect(isPatterned([...ID.slice(0, 24), null])).toBe(false);
  });

  it('a patterned board starts from the greedy-heavy prior; a random one from HUMAN_MODEL', () => {
    expect(fitHuman(ID, [], 'p')).toEqual(PATTERNED_MODEL);
    expect(fitHuman(shuffleWith(ID, seededRng(2)), [], 'p')).toEqual(HUMAN_MODEL);
    expect(fitHuman(ID, [], 'p', undefined, true)).toEqual(HUMAN_MODEL);
  });

  it('every call greedy: the prior gives way sooner (GREEDY_PRIOR_STRENGTH)', () => {
    expect(GREEDY_PRIOR_STRENGTH).toBeLessThan(3);
    const rng = seededRng(8);
    const layout = shuffleWith(ID, rng);
    const other = shuffleWith(ID, rng);
    const called: number[] = [];
    const calls: { number: number; byUserId: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const view = { yourLayout: i % 2 === 0 ? layout : other, calledNumbers: called, calls, players: [] };
      const n = i % 2 === 0 ? chooseCall(view, 'p', 'normal', rng) : ID.find((x) => !called.includes(x))!;
      called.push(n);
      calls.push({ number: n, byUserId: i % 2 === 0 ? 'p' : 'q' });
    }
    const fit = fitHuman(layout, calls, 'p');
    const plain = fitHuman(layout, calls, 'p', undefined, true);
    expect(fit.greedy).toBeGreaterThan(plain.greedy);
    expect(fit.greedy + fit.chase + fit.low + fit.uniform).toBeCloseTo(1, 5);
  });
});
