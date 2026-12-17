/**
 * Benchmark for God mode suggestions (`npm run god:bench`): pure simulated
 * games, no engine, no timers. One seat is the God mode holder; the others
 * are the real bots (their own code, at their level, on their own boards)
 * and the scripted human-like callers from bot.sim.ts. The holder plays one
 * of these, on the same games (same boards, same turn order, same seed):
 *
 *   lethal  no advice: calls like the lethal bot (fair, public info only)
 *   v1      follows the first suggestion engine (godSuggest.ts)
 *   v2      follows the search engine (godSearch.ts)
 *   v2swap  v2 with the swap switch on: follows swap tips too (the old
 *           planner: plans of up to 3 swaps, on the holder's turn only)
 *   swapmax the swap planner as live: on the holder's turn any plan the
 *           turn limit fits, off the turn plans and staging steps that fit
 *           the swap rate limit before the next call (see below)
 *   swapturn the same planner on the holder's turn only (no off-turn swaps)
 *   v2plain v2 with people fitted from the plain prior (before the
 *           patterned-board prior and the greedy-caller strength)
 *
 * Time, for swapmax: a simulated clock. Each call takes its caller a think
 * time (bots BOT_THINK_S, people PERSON_THINK_S, both uniform); the holder
 * makes a swap every SWAP_TAP_SECONDS and calls within the turn limit
 * (TURN_S). Swaps take tokens from a SWAP_BURST / SWAP_PER_SEC bucket on that
 * clock, as the server's limiter does. Off the turn the holder swaps only
 * within the next caller's think time. A board a swap completes wins on the
 * next call (with that call's co-winners), as in the engine.
 *
 * and, for fair hints (`npm run hints:bench`), one player without God mode:
 *
 *   none    no hints: calls like the human-like biased caller below
 *   greedy  plain greedy: the normal bot's call
 *   hint    follows a fair hint every turn (hints/fairHint.ts)
 *
 * The holder's board is a random arrangement in every mode, so only the
 * calls differ.
 */
import { LINES_TO_WIN, boardSpec } from '../game/board.util';
import { BotView, CallEntry, Level, Rng, chooseCall, chooseLayout, layoutStyleFor, linesOn, patternedBoards, seededRng, shuffleWith, uncalledNumbers } from '../bot/bot.strategy';
import type { SeatKind } from '../bot/bot.sim';
import { computeSuggestion } from './godSuggest';
import { fairHint } from '../hints/fairHint';
import { SearchInput, SearchOptions, SearchResult, SearchSeat, decisive, searchSuggestion } from './godSearch';
import { SWAP_TAP_SECONDS, swapMaxFor } from './godSuggest';
import { SWAP_BURST, SWAP_PER_SEC } from './swapLimit';
import type { BoardSize, BotLevel, WinPattern } from '../types';
import { goalOf } from '../game/win.pattern';

export type HolderMode = 'lethal' | 'v1' | 'v2' | 'v2swap' | 'swapmax' | 'swapturn' | 'v2plain' | 'none' | 'greedy' | 'hint';

/** Think time per call, seconds (uniform): bots at normal speed, people. */
const BOT_THINK_S: readonly [number, number] = [0.8, 2.5];
const PERSON_THINK_S: readonly [number, number] = [2, 6];
/** The holder's turn limit in the bench (the default room). */
const TURN_S = 30;
/** The holder's own call takes this long after the swaps. */
const HOLDER_CALL_S = 1;

export interface Decision {
  /** Calls made before this decision. */
  called: number;
  method: string;
  winChance: number | null;
  ms: number;
}

export interface GodGameResult {
  won: boolean;
  solo: boolean;
  /** Win share: 1 alone, 1/k for k co-winners. */
  share: number;
  calls: number;
  swaps: number;
  decisions: Decision[];
}

const BIASED_GREEDY_SHARE = 0.5;
const BIASED_SPREAD = 1.5;
const ALL = Array.from({ length: 25 }, (_, i) => i + 1);

/** The biased caller's non-greedy pick: low numbers first, loosely. */
function biasedPick(called: readonly number[], rng: Rng, size: BoardSize = 5): number {
  const left = uncalledNumbers(called, size);
  return left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
}

function layoutFor(kind: SeatKind, opponentIsBot: boolean[], rng: Rng, size: BoardSize = 5, pattern: WinPattern = 'classic'): number[] {
  if (kind.kind === 'bot') return chooseLayout(rng, kind.layout ?? layoutStyleFor(kind.level, opponentIsBot), size, pattern);
  const patterned = patternedBoards(size);
  if (kind.kind === 'lazy') return [...patterned[Math.floor(rng() * patterned.length)]];
  return chooseLayout(rng, 'random', size);
}

export interface GodGameOptions {
  search?: SearchOptions;
  /** Record a Decision per holder turn. */
  log?: boolean;
  /** Sees every position v2 searches (timing). */
  onSearch?: (input: SearchInput) => void;
  /** Board size (default 5). */
  size?: BoardSize;
  /** The winning pattern (default Classic). */
  pattern?: WinPattern;
}

/** The public bot badge a seat wears, or null for a person (and the holder). */
function badgeOf(k: SeatKind | 'holder'): { level: Level } | null {
  return k !== 'holder' && k.kind === 'bot' ? { level: k.level } : null;
}

/**
 * One game. Seat 0 is the holder, `opponents` the others. Boards and turn
 * order come from `seed` only, so every mode plays the same deal.
 */
export function simulateGodGame(opponents: readonly SeatKind[], mode: HolderMode, seed: number, opts: GodGameOptions = {}): GodGameResult {
  const setup = seededRng(seed);
  const rng = seededRng(seed ^ 0x5bd1e995);
  const size = opts.size ?? 5;
  const pattern = opts.pattern ?? 'classic';
  const { max } = boardSpec(size);
  const linesToWin = goalOf(size, pattern);
  const pat = pattern === 'classic' ? {} : { pattern };
  const kinds: (SeatKind | 'holder')[] = ['holder', ...opponents];
  const ids = kinds.map((_, i) => (i === 0 ? 'god' : `p${i}`));
  const isBot = kinds.map((k) => k !== 'holder' && k.kind === 'bot');
  const layouts = kinds.map((k, i) => (k === 'holder' ? chooseLayout(setup, 'random', size) : layoutFor(k, isBot.filter((_, j) => j !== i), setup, size, pattern)));
  const order = shuffleWith(kinds.map((_, i) => i), setup);
  const called: number[] = [];
  const calls: CallEntry[] = [];
  const decisions: Decision[] = [];
  let swaps = 0;
  const planner = mode === 'swapmax' || mode === 'swapturn';
  const timing = seededRng(seed ^ 0x2f6b1a3d);
  // The clock and the holder's swap bucket (swapmax).
  let clock = 0;
  let tokens = SWAP_BURST;
  let tokensAt = 0;
  const tokensNow = () => Math.min(SWAP_BURST, tokens + (clock - tokensAt) * SWAP_PER_SEC);
  const takeToken = (): boolean => {
    const t = tokensNow();
    if (t < 1) return false;
    tokens = t - 1;
    tokensAt = clock;
    return true;
  };
  const thinkOf = (i: number) => {
    const k = kinds[i];
    const [lo, hi] = k !== 'holder' && k.kind === 'bot' ? BOT_THINK_S : PERSON_THINK_S;
    return lo + timing() * (hi - lo);
  };
  /** The holder completed the board with a swap: the next call (anyone's) ends the game. */
  let complete = false;
  /** Off the turn: when the next caller's call lands (its think time, drawn when the holder started swapping). */
  let nextCallAt: number | null = null;
  const swapCells = (a: number, b: number) => {
    const l = layouts[0];
    [l[a], l[b]] = [l[b], l[a]];
    swaps++;
    if (linesOn(l, called, pattern) >= linesToWin) complete = true;
  };
  const viewFor = (i: number): BotView => ({
    yourLayout: layouts[i],
    calledNumbers: called,
    calls,
    // Bot seats wear their public badge, as in a live room (Lethal reads it).
    players: ids.map((userId, j) => ({ userId, linesCompleted: linesOn(layouts[j], called, pattern), quit: false, bot: badgeOf(kinds[j]) })),
    ...(pattern === 'classic' ? {} : { settings: { pattern } }),
  });
  const searchSeats = (): SearchSeat[] =>
    order.map((i) => {
      const k = kinds[i];
      return { userId: ids[i], layout: layouts[i], model: k !== 'holder' && k.kind === 'bot' ? k.level : 'human' };
    });
  const finish = (winners: number[]): GodGameResult => {
    const won = winners.includes(0);
    return { won, solo: won && winners.length === 1, share: won ? 1 / winners.length : 0, calls: called.length, swaps, decisions };
  };
  const winnersNow = () => layouts.map((l, i) => (linesOn(l, called, pattern) >= linesToWin ? i : -1)).filter((i) => i >= 0);

  for (let turn = 0; called.length < max; turn++) {
    const seatIndex = order[turn % order.length];
    const kind = kinds[seatIndex];
    let n: number;
    if (kind === 'holder') {
      const started = performance.now();
      if (mode === 'none' || mode === 'greedy') {
        n = mode === 'greedy' || rng() < BIASED_GREEDY_SHARE ? chooseCall(viewFor(0), ids[0], 'normal', rng) : biasedPick(called, rng, size);
        if (opts.log) decisions.push({ called: called.length, method: mode, winChance: null, ms: performance.now() - started });
      } else if (mode === 'hint') {
        const view = viewFor(0);
        const hint = fairHint({ holderId: ids[0], layout: view.yourLayout, calls, players: view.players, ...pat }, { budgetMs: Infinity });
        n = hint?.number ?? uncalledNumbers(called, size)[0];
        if (opts.log) decisions.push({ called: called.length, method: 'hint', winChance: null, ms: performance.now() - started });
      } else if (mode === 'lethal') {
        n = chooseCall(viewFor(0), ids[0], 'lethal', rng);
        if (opts.log) decisions.push({ called: called.length, method: 'lethal', winChance: null, ms: performance.now() - started });
      } else if (mode === 'v1') {
        const s = computeSuggestion({
          holderId: ids[0],
          seats: order.map((i) => {
            const k = kinds[i];
            return { userId: ids[i], layout: layouts[i], bot: k !== 'holder' && k.kind === 'bot' ? (k.level as BotLevel) : null };
          }),
          calls,
          ...pat,
        });
        n = s.best ?? uncalledNumbers(called, size)[0];
        if (opts.log) decisions.push({ called: called.length, method: 'v1', winChance: null, ms: performance.now() - started });
      } else if (planner) {
        // The planner on the holder's turn: swaps the turn limit fits, then the call.
        const inputNow = (): SearchInput => ({ holderId: ids[0], seats: searchSeats(), calls, ...pat, swaps: true, stage: true, swapMax: swapMaxFor(true, tokensNow(), TURN_S - (clock - turnStart)) });
        const turnStart = clock;
        let s: SearchResult = complete ? { best: null, avoid: [], winChance: 1, swap: null, gain: null, method: 'none', work: 0 } : searchSuggestion(inputNow(), opts.search);
        if (opts.log) decisions.push({ called: called.length, method: s.method, winChance: s.winChance, ms: performance.now() - started });
        let guard = 0;
        while (s.swap && guard++ < 40 && takeToken()) {
          swapCells(s.swap.a, s.swap.b);
          clock += SWAP_TAP_SECONDS;
          s = decisive(inputNow()) ?? searchSuggestion(inputNow(), opts.search);
        }
        clock += HOLDER_CALL_S;
        n = s.best ?? (decisive({ ...inputNow(), swaps: false })?.best ?? null) ?? uncalledNumbers(called, size)[0];
      } else {
        const swapsOn = mode === 'v2swap';
        const input: SearchInput = { holderId: ids[0], seats: searchSeats(), calls, ...pat, swaps: swapsOn };
        opts.onSearch?.(input);
        let s: SearchResult = searchSuggestion(input, mode === 'v2plain' ? { ...opts.search, plainHumanPrior: true } : opts.search);
        if (opts.log) decisions.push({ called: called.length, method: s.method, winChance: s.winChance, ms: performance.now() - started });
        // Follow swap tips one at a time, as a person would, until the plan is done.
        let guard = 0;
        while (s.swap && guard++ < 25) {
          const l = layouts[0];
          [l[s.swap.a], l[s.swap.b]] = [l[s.swap.b], l[s.swap.a]];
          swaps++;
          if (linesOn(l, called, pattern) >= linesToWin) return finish(winnersNow());
          s = searchSuggestion({ holderId: ids[0], seats: searchSeats(), calls, ...pat, swaps: swapsOn }, opts.search);
        }
        n = s.best ?? uncalledNumbers(called, size)[0];
      }
    } else if (kind.kind === 'bot' || kind.kind === 'lazy' || (kind.kind === 'biased' && rng() < BIASED_GREEDY_SHARE)) {
      const level: Level = kind.kind === 'bot' ? kind.level : 'normal';
      n = chooseCall(viewFor(seatIndex), ids[seatIndex], level, rng);
    } else if (kind.kind === 'lowFirst') {
      n = uncalledNumbers(called, size)[0];
    } else if (kind.kind === 'biased') {
      const left = uncalledNumbers(called, size);
      n = left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
    } else {
      const left = uncalledNumbers(called, size);
      n = left[Math.floor(rng() * left.length)];
    }
    if (kind !== 'holder') clock = nextCallAt !== null ? Math.max(clock, nextCallAt) : clock + thinkOf(seatIndex);
    nextCallAt = null;
    called.push(n);
    calls.push({ number: n, byUserId: ids[seatIndex], auto: false });
    const winners = winnersNow();
    if (winners.length > 0) return finish(winners);
    if (mode === 'swapmax' && !complete) {
      // Off the turn: swaps that fit the rate limit, within the next caller's think time.
      const next = order[(turn + 1) % order.length];
      if (next !== 0) {
        const window = thinkOf(next);
        nextCallAt = clock + window;
        let used = 0;
        let guard = 0;
        while (guard++ < SWAP_BURST && used + SWAP_TAP_SECONDS <= window) {
          const r = decisive({ holderId: ids[0], seats: searchSeats(), calls, ...pat, swaps: true, stage: true, onTurn: false, toCall: ids[next], swapMax: swapMaxFor(false, tokensNow(), TURN_S) });
          if (!r?.swap || !takeToken()) break;
          swapCells(r.swap.a, r.swap.b);
          used += SWAP_TAP_SECONDS;
          clock += SWAP_TAP_SECONDS;
          if (complete) break;
        }
      }
    }
  }
  return finish([]);
}

const bot = (level: Level): SeatKind => ({ kind: 'bot', level });
const biased: SeatKind = { kind: 'biased' };
const lazy: SeatKind = { kind: 'lazy' };
const random: SeatKind = { kind: 'random' };

export interface GodTable {
  name: string;
  opponents: SeatKind[];
}

/** Tables: 2 to 8 players, bots (hard, lethal) and human-like callers mixed. */
export const GOD_TABLES: readonly GodTable[] = [
  { name: '2p vs lethal', opponents: [bot('lethal')] },
  { name: '2p vs hard', opponents: [bot('hard')] },
  { name: '2p vs biased human', opponents: [biased] },
  { name: '3p vs lethal, hard', opponents: [bot('lethal'), bot('hard')] },
  { name: '3p vs biased, lazy', opponents: [biased, lazy] },
  { name: '4p vs lethal, hard, biased', opponents: [bot('lethal'), bot('hard'), biased] },
  { name: '4p vs 3 hard', opponents: [bot('hard'), bot('hard'), bot('hard')] },
  { name: '6p vs 2 lethal, hard, biased, random', opponents: [bot('lethal'), bot('lethal'), bot('hard'), biased, random] },
  { name: '8p vs lethal, 2 hard, normal, biased, lazy, random', opponents: [bot('lethal'), bot('hard'), bot('hard'), bot('normal'), biased, lazy, random] },
  { name: '4p vs 3 lazy (typed-in-order)', opponents: [lazy, lazy, lazy] },
  { name: '4p vs 3 lethal', opponents: [bot('lethal'), bot('lethal'), bot('lethal')] },
];

export { ALL as _ALL };

// ---------------------------------------------------------------------------
// Avoid-list precision
// ---------------------------------------------------------------------------

export interface AvoidProbe {
  engine: 'v1' | 'v2';
  /** Rise in P(someone else wins) over the engine's own best, by real-policy rollouts. */
  rise: number;
  avoided: boolean;
}

/** Real policies for every seat after the probed call; the holder plays greedy on its own board. Lethal samples less, for speed. */
function playOutReal(kinds: readonly (SeatKind | 'holder')[], layouts: number[][], order: number[], ids: string[], called0: number[], calls0: CallEntry[], turn0: number, rng: Rng): number {
  const called = [...called0];
  const calls = [...calls0];
  for (let turn = turn0; called.length < 25; turn++) {
    const s = order[turn % order.length];
    const kind = kinds[s];
    const view: BotView = { yourLayout: layouts[s], calledNumbers: called, calls, players: ids.map((userId, j) => ({ userId, linesCompleted: linesOn(layouts[j], called), quit: false, bot: badgeOf(kinds[j]) })) };
    let n: number;
    if (kind === 'holder' || kind.kind === 'lazy' || (kind.kind === 'biased' && rng() < BIASED_GREEDY_SHARE)) n = chooseCall(view, ids[s], 'normal', rng);
    else if (kind.kind === 'bot') n = chooseCall(view, ids[s], kind.level, rng, { maxSamples: 24 });
    else if (kind.kind === 'lowFirst') n = uncalledNumbers(called)[0];
    else if (kind.kind === 'biased') {
      const left = uncalledNumbers(called);
      n = left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
    } else {
      const left = uncalledNumbers(called);
      n = left[Math.floor(rng() * left.length)];
    }
    called.push(n);
    calls.push({ number: n, byUserId: ids[s], auto: false });
    const winners = layouts.map((l, i) => (linesOn(l, called) >= LINES_TO_WIN ? i : -1)).filter((i) => i >= 0);
    if (winners.length > 0) return winners.some((w) => w !== 0) ? 1 : 0;
  }
  return 0;
}

/**
 * Plays one v2 game; at some holder turns, asks both engines for their
 * avoid list and measures, with `rollouts` real-policy playouts per number
 * (common random numbers), how much each avoided number (and a few that were
 * not avoided, for contrast) raises the others' chance to win over the
 * engine's own best.
 */
export function probeAvoid(opponents: readonly SeatKind[], seed: number, rollouts: number, search?: SearchOptions): AvoidProbe[] {
  const setup = seededRng(seed);
  const rng = seededRng(seed ^ 0x5bd1e995);
  const kinds: (SeatKind | 'holder')[] = ['holder', ...opponents];
  const ids = kinds.map((_, i) => (i === 0 ? 'god' : `p${i}`));
  const isBot = kinds.map((k) => k !== 'holder' && k.kind === 'bot');
  const layouts = kinds.map((k, i) => (k === 'holder' ? chooseLayout(setup, 'random') : layoutFor(k, isBot.filter((_, j) => j !== i), setup)));
  const order = shuffleWith(kinds.map((_, i) => i), setup);
  const called: number[] = [];
  const calls: CallEntry[] = [];
  const out: AvoidProbe[] = [];
  const seatsV2 = (): SearchSeat[] => order.map((i) => ({ userId: ids[i], layout: layouts[i], model: kinds[i] !== 'holder' && (kinds[i] as SeatKind).kind === 'bot' ? ((kinds[i] as { level: Level }).level) : 'human' }));
  const seatsV1 = () => order.map((i) => ({ userId: ids[i], layout: layouts[i], bot: kinds[i] !== 'holder' && (kinds[i] as SeatKind).kind === 'bot' ? ((kinds[i] as { level: Level }).level as BotLevel) : null }));
  const lossAfter = (n: number, turn: number, crn: number): number => {
    let loss = 0;
    for (let r = 0; r < rollouts; r++) {
      const c = [...called, n];
      const cl = [...calls, { number: n, byUserId: ids[0], auto: false }];
      const winners = layouts.map((l, i) => (linesOn(l, c) >= LINES_TO_WIN ? i : -1)).filter((i) => i >= 0);
      if (winners.length > 0) loss += winners.some((w) => w !== 0) ? 1 : 0;
      else loss += playOutReal(kinds, layouts, order, ids, c, cl, turn + 1, seededRng(crn + r * 977));
    }
    return loss / rollouts;
  };
  for (let turn = 0; called.length < 25; turn++) {
    const s = order[turn % order.length];
    const kind = kinds[s];
    let n: number;
    if (kind === 'holder') {
      const v2 = searchSuggestion({ holderId: ids[0], seats: seatsV2(), calls }, search);
      n = v2.best ?? uncalledNumbers(called)[0];
      if (v2.method === 'exact' || v2.method === 'rollouts') {
        const v1 = computeSuggestion({ holderId: ids[0], seats: seatsV1(), calls });
        const crn = Math.floor(rng() * 1e9);
        const cache = new Map<number, number>();
        const L = (x: number) => {
          if (!cache.has(x)) cache.set(x, lossAfter(x, turn, crn));
          return cache.get(x)!;
        };
        const left = uncalledNumbers(called);
        for (const [engine, best, avoid] of [['v2', v2.best!, v2.avoid], ['v1', v1.best!, v1.avoid]] as const) {
          const contrast = shuffleWith(left.filter((x) => x !== best && !avoid.includes(x)), rng).slice(0, 3);
          for (const x of avoid) out.push({ engine, rise: L(x) - L(best), avoided: true });
          for (const x of contrast) out.push({ engine, rise: L(x) - L(best), avoided: false });
        }
      }
    } else if (kind.kind === 'bot' || kind.kind === 'lazy' || (kind.kind === 'biased' && rng() < BIASED_GREEDY_SHARE)) {
      const view: BotView = { yourLayout: layouts[s], calledNumbers: called, calls, players: ids.map((userId, j) => ({ userId, linesCompleted: linesOn(layouts[j], called), quit: false })) };
      n = chooseCall(view, ids[s], kind.kind === 'bot' ? kind.level : 'normal', rng);
    } else if (kind.kind === 'lowFirst') {
      n = uncalledNumbers(called)[0];
    } else if (kind.kind === 'biased') {
      const left = uncalledNumbers(called);
      n = left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
    } else {
      const left = uncalledNumbers(called);
      n = left[Math.floor(rng() * left.length)];
    }
    called.push(n);
    calls.push({ number: n, byUserId: ids[s], auto: false });
    if (layouts.some((l) => linesOn(l, called) >= LINES_TO_WIN)) break;
  }
  return out;
}
