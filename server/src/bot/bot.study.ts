/**
 * Bot and suggestion study (docs/research/bot-and-suggestions-study.md).
 * Run with `npm run bot:study -- exp=<name>` (scripts/bot/study.ts). Study
 * code only: nothing here is used by the game.
 *
 * One simulated game per seed. Seat 0 ("us") is the player under test; the
 * other seats are the real bots (their own code) or the scripted human-like
 * callers of bot.sim.ts. The deal (opponent boards, turn order) depends on
 * the seed only, so every variant of seat 0 plays the same deals and
 * differences can be paired per game.
 *
 * Seat 0 variants:
 *   bot     a bot level (easy, normal, hard, lethal), lethal with its live 20 ms budget
 *   lethal  lethal with an explicit budget / sample cap and layout
 *   ref     the slow fair reference player (below)
 *   god     the same search, but it sees every board (an all-seeing upper bound)
 *   v1, v2  God mode suggestion engines, followed every turn (v2: 5x5 only)
 *   hybrid  one variant early, another once few numbers are left (phase split)
 *
 * The reference player ("ref") uses public information only:
 *   - per opponent a particle filter over their hidden board, built as the
 *     game goes: each called number is placed on a cell consistent with
 *     the opponent's known board style (a bot's 'exploit'/'edge' board puts
 *     1..16 on a minimal 5-line set; a lazy human types a patterned board)
 *     and, for their own calls, weighted by how likely their calling model
 *     makes that call from that cell (greedy bots: the greedy argmax);
 *     particles must match the opponent's public line count;
 *   - at each decision, for every number left: W rollouts to the end of the
 *     game, each on a board set drawn from the filters, opponents calling by
 *     their model, us calling greedily (common random numbers across
 *     candidates). Pick the number with the best mean win share.
 * With `model: 'blind'` it skips the inference (random boards, uniform
 * callers): the gap to 'true' is the value of reading opponents' calls.
 */
import { boardLines, boardSpec } from '../../../shared/src/game/board.util';
import type { BoardSize } from '../../../shared/src/types';
import { BotView, CallEntry, Level, Rng, chooseCall, chooseLayout, layoutStyleFor, patternedBoards, seededRng, shuffleWith } from './bot.strategy';
import type { LethalOptions } from './bot.lethal';
import { computeSuggestion } from '../godmode/godSuggest';
import { SearchOptions, SearchSeat, searchSuggestion } from '../godmode/godSearch';
import type { BotLevel } from '../types';

// ---------------------------------------------------------------------------
// Geometry and fast boards
// ---------------------------------------------------------------------------

export interface Geo {
  size: number;
  cells: number;
  max: number;
  nn: number;
  ltw: number;
  nl: number;
  cellLines: number[][];
  minUnions: number[][];
  patterns: number[][];
}

const GEOS = new Map<number, Geo>();
export function geoOf(size: BoardSize): Geo {
  let g = GEOS.get(size);
  if (g) return g;
  const spec = boardSpec(size);
  const lines = boardLines(size).map((l) => [...l]);
  const cellLines = Array.from({ length: spec.cells }, (_, c) => lines.map((l, i) => (l.includes(c) ? i : -1)).filter((i) => i >= 0));
  let best: number[][] = [];
  let bestSize = Infinity;
  const pick = (start: number, chosen: number[]) => {
    if (chosen.length === spec.linesToWin) {
      const cells = new Set<number>();
      for (const l of chosen) for (const c of lines[l]) cells.add(c);
      if (cells.size < bestSize) {
        bestSize = cells.size;
        best = [];
      }
      if (cells.size === bestSize) best.push([...cells]);
      return;
    }
    for (let l = start; l < lines.length; l++) pick(l + 1, [...chosen, l]);
  };
  pick(0, []);
  g = { size, cells: spec.cells, max: spec.max, nn: spec.max + 1, ltw: spec.linesToWin, nl: lines.length, cellLines, minUnions: best, patterns: patternedBoards(size).map((p) => [...p]) };
  GEOS.set(size, g);
  return g;
}

/** A board: number -> cell, marks per line, lines done. */
export interface Brd {
  pos: Int8Array;
  marks: Int8Array;
  done: number;
}

function brdOf(g: Geo, layout: readonly number[], called: Iterable<number>): Brd {
  const pos = new Int8Array(g.nn).fill(-1);
  layout.forEach((n, c) => (pos[n] = c));
  const b: Brd = { pos, marks: new Int8Array(g.nl), done: 0 };
  for (const n of called) markBrd(g, b, n);
  return b;
}

function cloneBrd(b: Brd): Brd {
  return { pos: b.pos, marks: b.marks.slice(), done: b.done };
}

function markBrd(g: Geo, b: Brd, n: number): void {
  const c = b.pos[n];
  if (c < 0) return;
  for (const l of g.cellLines[c]) if (++b.marks[l] === g.size) b.done++;
}

const SHAPE = [0, 1, 3, 9, 27, 81, 243];
/** `normal`'s greedy score of a cell (win, lines completed, shape, flexibility). */
function cellScore(g: Geo, marks: Int8Array, done: number, c: number): number {
  let gain = 0;
  let shape = 0;
  for (const l of g.cellLines[c]) {
    const m = marks[l];
    if (m === g.size - 1) gain++;
    else shape += SHAPE[m + 1];
  }
  return (done + gain >= g.ltw ? 1e6 : 0) + gain * 1000 + shape + g.cellLines[c].length * 0.01;
}

/** P(k-th lowest number left) for the biased caller's low pick: floor(-1.5 ln(1-u)). */
function lowProb(k: number, left: number): number {
  if (k >= left - 1) return Math.exp(-k / 1.5);
  return Math.exp(-k / 1.5) - Math.exp(-(k + 1) / 1.5);
}

// ---------------------------------------------------------------------------
// Seats
// ---------------------------------------------------------------------------

export type Opp = { kind: 'bot'; level: Level } | { kind: 'biased' } | { kind: 'random' } | { kind: 'lazy' } | { kind: 'skilled'; level: Level };

export type LayoutPick = 'auto' | 'exploit' | 'edge' | 'random' | 'anti';

export interface RefCfg {
  /** Rollouts per candidate (each on a freshly drawn board set). */
  worlds: number;
  /** Particles per opponent. */
  particles: number;
  /** 'true': opponents' board style and calling model; 'blind': random boards, no inference. */
  model: 'true' | 'blind';
  /** false: particles are not weighted by how likely the opponent's own calls are (no reading of their call choices). */
  infer?: boolean;
  /** false: every opponent's board is a random arrangement (ignores the bots' known board style and patterned boards). */
  prior?: boolean;
}

export type Us =
  | { name: string; kind: 'bot'; level: Level; layout?: LayoutPick }
  | { name: string; kind: 'lethal'; opts: LethalOptions; layout?: LayoutPick }
  | { name: string; kind: 'ref'; cfg: RefCfg; layout?: LayoutPick }
  | { name: string; kind: 'god'; worlds: number; layout?: LayoutPick }
  | { name: string; kind: 'v1'; layout?: LayoutPick }
  | { name: string; kind: 'v2'; search: SearchOptions; swaps?: boolean; layout?: LayoutPick }
  /** v2's calls, plus the most aggressive swap use: as soon as enough numbers are called, rearrange the board onto a minimal line set. */
  | { name: string; kind: 'swapmax'; search: SearchOptions; layout?: LayoutPick }
  | { name: string; kind: 'hybrid'; early: Us; late: Us; at: number; layout?: LayoutPick };

export interface Table {
  name: string;
  size: BoardSize;
  opponents: Opp[];
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

/** 'anti': the numbers above the early set go on the minimal line set first, so a board needing 1..16 shares as little as possible with ours. */
function antiLayout(g: Geo, rng: Rng): number[] {
  const union = g.minUnions[Math.floor(rng() * g.minUnions.length)];
  const k = union.length;
  const late = shuffleWith(Array.from({ length: g.max - k }, (_, i) => k + 1 + i), rng);
  const early = shuffleWith(Array.from({ length: k }, (_, i) => i + 1), rng);
  const onUnion = [...late, ...early].slice(0, k);
  const rest = [...late, ...early].slice(k);
  const inU = new Set(union);
  const layout = new Array<number>(g.cells);
  shuffleWith(union, rng).forEach((c, i) => (layout[c] = onUnion[i]));
  Array.from({ length: g.cells }, (_, c) => c)
    .filter((c) => !inU.has(c))
    .forEach((c, i) => (layout[c] = rest[i]));
  return layout;
}

function usLayout(us: Us, g: Geo, othersBot: boolean[], rng: Rng): number[] {
  const pick = us.layout ?? (us.kind === 'god' || us.kind === 'v1' || us.kind === 'v2' ? 'random' : 'auto');
  if (pick === 'anti') return antiLayout(g, rng);
  if (pick === 'auto') {
    const level: Level = us.kind === 'bot' ? us.level : us.kind === 'hybrid' && us.early.kind === 'bot' ? us.early.level : 'lethal';
    return chooseLayout(rng, layoutStyleFor(level, othersBot), g.size as BoardSize);
  }
  return chooseLayout(rng, pick, g.size as BoardSize);
}

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------

export interface GameCtx {
  g: Geo;
  ids: string[];
  /** Seat kinds; index 0 = us. */
  opps: Opp[];
  order: number[];
  layouts: number[][];
  /** Each seat's public bot badge (null: a person). */
  badges: ({ level: Level } | null)[];
  /** Set by a God mode controller after it rearranged layouts[0] (swaps). */
  dirty?: boolean;
  swaps?: number;
}

interface Controller {
  onCall(n: number, by: number, lines: number[]): void;
  choose(called: number[], calls: CallEntry[], lines: number[]): number;
}

export interface GameResult {
  seed: number;
  share: number;
  calls: number;
  ms: number[];
}

function uncalled(g: Geo, called: readonly number[]): number[] {
  const s = new Uint8Array(g.nn);
  for (const n of called) s[n] = 1;
  const out: number[] = [];
  for (let n = 1; n <= g.max; n++) if (!s[n]) out.push(n);
  return out;
}

export function playGame(table: Table, us: Us, seed: number): GameResult {
  const g = geoOf(table.size);
  const n = table.opponents.length + 1;
  const ids = Array.from({ length: n }, (_, i) => `p${i}`);
  const setup = seededRng(seed);
  // Every seat that is a bot (we count as one) shows a bot badge.
  const isBot = [true, ...table.opponents.map((o) => o.kind === 'bot')];
  const layouts: number[][] = new Array(n);
  for (let i = 1; i < n; i++) {
    const o = table.opponents[i - 1];
    const othersBot = isBot.filter((_, j) => j !== i);
    if (o.kind === 'bot') layouts[i] = chooseLayout(setup, layoutStyleFor(o.level, othersBot), table.size);
    else if (o.kind === 'lazy') layouts[i] = [...g.patterns[Math.floor(setup() * g.patterns.length)]];
    else layouts[i] = chooseLayout(setup, 'random', table.size);
  }
  const order = shuffleWith(Array.from({ length: n }, (_, i) => i), seededRng(seed ^ 0x2545f491));
  layouts[0] = usLayout(us, g, isBot.slice(1), seededRng(seed * 7 + 3));
  const rngs = ids.map((_, i) => seededRng((seed * 31 + 17 * i + 5) >>> 0));
  // Public bot badges: seat 0 wears its level (lethal for the non-bot variants, whose board is lethal's).
  const badges = [{ level: us.kind === 'bot' ? us.level : 'lethal' } as { level: Level }, ...table.opponents.map((o) => (o.kind === 'bot' ? { level: o.level } : null))];
  const ctx: GameCtx = { g, ids, opps: table.opponents, order, layouts, badges };
  const ctl = controllerFor(us, ctx, seededRng((seed * 131 + 7) >>> 0));
  const called: number[] = [];
  const calls: CallEntry[] = [];
  const brds = layouts.map((l) => brdOf(g, l, []));
  const ms: number[] = [];
  const lines = () => brds.map((b) => b.done);
  const view = (i: number): BotView => ({ yourLayout: layouts[i], calledNumbers: called, calls, players: ids.map((userId, j) => ({ userId, linesCompleted: brds[j].done, quit: false, bot: ctx.badges[j] })) });
  for (let turn = 0; called.length < g.max; turn++) {
    const seat = order[turn % n];
    let x: number;
    if (seat === 0) {
      const t0 = performance.now();
      x = ctl.choose(called, calls, lines());
      ms.push(performance.now() - t0);
      if (ctx.dirty) {
        // Swaps made before the call: the call itself may complete the board.
        brds[0] = brdOf(g, layouts[0], called);
        ctx.dirty = false;
      }
    } else {
      const o = table.opponents[seat - 1];
      const rng = rngs[seat];
      if (o.kind === 'bot') x = chooseCall(view(seat), ids[seat], o.level, rng);
      else if (o.kind === 'skilled') x = chooseCall(view(seat), ids[seat], o.level, rng);
      else if (o.kind === 'lazy' || (o.kind === 'biased' && rng() < 0.5)) x = chooseCall(view(seat), ids[seat], 'normal', rng);
      else if (o.kind === 'biased') {
        const left = uncalled(g, called);
        x = left[Math.min(left.length - 1, Math.floor(-1.5 * Math.log(1 - rng())))];
      } else {
        const left = uncalled(g, called);
        x = left[Math.floor(rng() * left.length)];
      }
    }
    called.push(x);
    calls.push({ number: x, byUserId: ids[seat] });
    for (const b of brds) markBrd(g, b, x);
    const ls = lines();
    const winners = ls.map((d, i) => (d >= g.ltw ? i : -1)).filter((i) => i >= 0);
    if (winners.length) return { seed, share: winners.includes(0) ? 1 / winners.length : 0, calls: called.length, ms };
    ctl.onCall(x, seat, ls);
    if (ctx.dirty) {
      // Swaps between calls: a board they complete wins on the next call (engine rule).
      brds[0] = brdOf(g, layouts[0], called);
      ctx.dirty = false;
    }
  }
  return { seed, share: 0, calls: g.max, ms };
}

// ---------------------------------------------------------------------------
// Controllers for seat 0
// ---------------------------------------------------------------------------

function controllerFor(us: Us, ctx: GameCtx, rng: Rng): Controller {
  const { g, ids, layouts } = ctx;
  const view = (called: number[], calls: CallEntry[], lines: number[]): BotView => ({
    yourLayout: layouts[0],
    calledNumbers: called,
    calls,
    players: ids.map((userId, j) => ({ userId, linesCompleted: lines[j], quit: false, bot: ctx.badges[j] })),
  });
  const none = () => undefined;
  switch (us.kind) {
    case 'bot':
      return { onCall: none, choose: (c, cl, l) => chooseCall(view(c, cl, l), ids[0], us.level, rng) };
    case 'lethal':
      return { onCall: none, choose: (c, cl, l) => chooseCall(view(c, cl, l), ids[0], 'lethal', rng, us.opts) };
    case 'ref':
      return new RefPlayer(ctx, us.cfg, rng, false, 0);
    case 'god':
      return new RefPlayer(ctx, { worlds: us.worlds, particles: 1, model: 'true' }, rng, true, 0);
    case 'v1':
      return {
        onCall: none,
        choose: (c, cl) => {
          const s = computeSuggestion({
            holderId: ids[0],
            seats: ctx.order.map((i) => ({ userId: ids[i], layout: layouts[i], bot: i === 0 ? null : ctx.opps[i - 1].kind === 'bot' ? ((ctx.opps[i - 1] as { level: Level }).level as BotLevel) : null })),
            calls: cl,
          });
          return s.best ?? uncalled(g, c)[0];
        },
      };
    case 'v2': {
      const ask = (cl: CallEntry[]) => {
        const seats: SearchSeat[] = ctx.order.map((i) => ({ userId: ids[i], layout: layouts[i], model: i === 0 ? 'human' : ctx.opps[i - 1].kind === 'bot' ? (ctx.opps[i - 1] as { level: Level }).level : 'human' }));
        return searchSuggestion({ holderId: ids[0], seats, calls: cl.map((x) => ({ number: x.number, byUserId: x.byUserId })), swaps: !!us.swaps }, { ...us.search, seed: Math.floor(rng() * 1e9) });
      };
      return {
        onCall: none,
        choose: (c, cl) => {
          let r = ask(cl);
          // Follow swap tips one at a time, as a person would.
          for (let guard = 0; r.swap && guard < 25; guard++) {
            const l = layouts[0];
            [l[r.swap.a], l[r.swap.b]] = [l[r.swap.b], l[r.swap.a]];
            ctx.dirty = true;
            ctx.swaps = (ctx.swaps ?? 0) + 1;
            r = ask(cl);
          }
          return r.best ?? uncalled(g, c)[0];
        },
      };
    }
    case 'swapmax':
      return swapMaxController(ctx, us.search, rng);
    case 'hybrid': {
      const early = controllerFor(us.early, ctx, rng);
      const late = controllerFor(us.late, ctx, rng);
      return {
        onCall: (n, by, l) => {
          early.onCall(n, by, l);
          late.onCall(n, by, l);
        },
        choose: (c, cl, l) => (g.max - c.length <= us.at ? late : early).choose(c, cl, l),
      };
    }
  }
}

/**
 * God mode with swaps used to the full. Calls as v2 (no swap tips). Once
 * k-1 numbers are called (k = minimal line set, 16 on 5x5), on our turn:
 * put k-1 called numbers on a minimal line set, an uncalled number X in its
 * last cell, and call X (wins now; X chosen so it hands nobody else a
 * win if possible). Between calls, once k numbers are called: rearrange to
 * a complete board, which wins on the next call.
 */
function swapMaxController(ctx: GameCtx, search: SearchOptions, rng: Rng): Controller {
  const { g, ids, layouts, order } = ctx;
  const k = g.minUnions[0].length;
  const v2 = controllerFor({ name: 'v2', kind: 'v2', search }, ctx, rng);
  const rearrange = (calledNow: number[], hole: number | null) => {
    const union = g.minUnions[Math.floor(rng() * g.minUnions.length)];
    const onU = calledNow.slice(0, hole === null ? k : k - 1);
    if (hole !== null) onU.push(hole);
    const onSet = new Set(onU);
    const rest = shuffleWith(Array.from({ length: g.max }, (_, i) => i + 1).filter((n) => !onSet.has(n)), rng);
    const inU = new Set(union);
    const next = new Array<number>(g.cells);
    union.forEach((c, i) => (next[c] = onU[i]));
    let r = 0;
    for (let c = 0; c < g.cells; c++) if (!inU.has(c)) next[c] = rest[r++];
    const old = layouts[0];
    let moved = 0;
    for (let c = 0; c < g.cells; c++) if (old[c] !== next[c]) moved++;
    ctx.swaps = (ctx.swaps ?? 0) + Math.max(0, moved - 1);
    layouts[0] = next;
    ctx.dirty = true;
  };
  const seen: number[] = [];
  let complete = false;
  return {
    onCall: (n) => {
      seen.push(n);
      if (!complete && seen.length >= k) {
        rearrange(seen, null);
        complete = true;
      }
    },
    choose: (c, cl, l) => {
      if (complete) return v2.choose(c, cl, l);
      if (c.length >= k - 1) {
        const left = uncalled(g, c);
        // Prefer an X that completes nobody else's board.
        const safe = left.filter((x) => order.every((i) => i === 0 || brdOf(g, layouts[i], [...c, x]).done < g.ltw));
        const pool = safe.length ? safe : left;
        const x = pool[Math.floor(rng() * pool.length)];
        rearrange(c, x);
        complete = true;
        return x;
      }
      return v2.choose(c, cl, l);
    },
  };
}

// ---------------------------------------------------------------------------
// Opponent models (what the reference player believes)
// ---------------------------------------------------------------------------

type Prior = 'random' | 'pattern' | 'exploit' | 'edge';
type Policy = 'greedy' | 'uniform' | 'biased' | 'low';
interface Model {
  prior: Prior;
  policy: Policy;
  /** Share of calls off the greedy argmax. */
  eps: number;
}

function modelOf(ctx: GameCtx, seat: number, cfg: RefCfg): Model {
  const m = modelTrue(ctx, seat, cfg);
  return cfg.prior === false ? { ...m, prior: 'random' } : m;
}

function modelTrue(ctx: GameCtx, seat: number, cfg: RefCfg): Model {
  if (cfg.model === 'blind') return { prior: 'random', policy: 'uniform', eps: 1 };
  const o = ctx.opps[seat - 1];
  if (o.kind === 'bot') {
    const isBot = [true, ...ctx.opps.map((x) => x.kind === 'bot')];
    const style = layoutStyleFor(o.level, isBot.filter((_, j) => j !== seat));
    const prior: Prior = style === 'edge' ? 'edge' : 'exploit';
    if (o.level === 'easy') return { prior, policy: 'uniform', eps: 1 };
    return { prior, policy: 'greedy', eps: o.level === 'normal' ? 0.03 : o.level === 'hard' ? 0.1 : 0.35 };
  }
  if (o.kind === 'skilled') return { prior: 'random', policy: 'greedy', eps: 0.03 };
  if (o.kind === 'lazy') return { prior: 'pattern', policy: 'greedy', eps: 0.03 };
  if (o.kind === 'biased') return { prior: 'random', policy: 'biased', eps: 0.03 };
  return { prior: 'random', policy: 'uniform', eps: 1 };
}

/** One hypothesis about an opponent's board, filled in as numbers are called. */
interface Particle {
  /** number -> cell, -1 while unplaced (always placed once called). */
  pos: Int8Array;
  /** cell -> number, 0 while empty. */
  cellNum: Int8Array;
  /** Cell class (1 = on the minimal line set for 'exploit'/'edge' boards). */
  cls: Uint8Array;
  /** Number class: placed only on cells of the same class. */
  ncls: Uint8Array;
  marks: Int8Array;
  done: number;
  logw: number;
  /** cell -> 1 once its number has been called. */
  calledCell: Uint8Array;
}

class OppFilter {
  parts: Particle[] = [];
  constructor(
    private g: Geo,
    readonly model: Model,
    count: number,
    rng: Rng,
    private infer = true,
  ) {
    for (let i = 0; i < count; i++) this.parts.push(this.fresh(rng, i));
  }

  private fresh(rng: Rng, i: number): Particle {
    const g = this.g;
    const p: Particle = { pos: new Int8Array(g.nn).fill(-1), cellNum: new Int8Array(g.cells), cls: new Uint8Array(g.cells), ncls: new Uint8Array(g.nn), marks: new Int8Array(g.nl), done: 0, logw: 0, calledCell: new Uint8Array(g.cells) };
    const m = this.model.prior;
    if (m === 'pattern') {
      const pat = g.patterns[i % g.patterns.length];
      pat.forEach((n, c) => {
        p.pos[n] = c;
        p.cellNum[c] = n;
      });
    } else if (m === 'exploit' || m === 'edge') {
      const u = g.minUnions[Math.floor(rng() * g.minUnions.length)];
      for (const c of u) p.cls[c] = 1;
      const k = u.length;
      for (let n = 1; n <= k; n++) p.ncls[n] = 1;
      if (m === 'edge') {
        const early = shuffleWith(Array.from({ length: k }, (_, j) => j + 1), rng);
        const late = shuffleWith(Array.from({ length: g.max - k }, (_, j) => k + 1 + j), rng);
        for (let j = 0; j < 2; j++) {
          p.ncls[early[j]] = 0;
          p.ncls[late[j]] = 1;
        }
      }
    }
    return p;
  }

  /** `n` was called (by this opponent if `own`); `lines` is their public count afterwards. */
  update(n: number, own: boolean, lines: number, rankOfN: number, leftBefore: number, rng: Rng): void {
    const g = this.g;
    const { policy, eps } = this.model;
    const weigh = own && policy !== 'uniform' && this.infer;
    const low = policy === 'biased' ? lowProb(rankOfN, leftBefore) : 0;
    const greedyShare = policy === 'biased' ? 0.5 : 1;
    const cand: number[] = [];
    const lik: number[] = [];
    for (const p of this.parts) {
      let best = -Infinity;
      let nBest = 0;
      if (weigh) {
        for (let c = 0; c < g.cells; c++) {
          if (p.calledCell[c]) continue;
          const s = cellScore(g, p.marks, p.done, c);
          if (s > best + 1e-9) {
            best = s;
            nBest = 1;
          } else if (s > best - 1e-9) nBest++;
        }
      }
      const likOf = (c: number) => {
        if (!weigh) return 1;
        const isBest = Math.abs(cellScore(g, p.marks, p.done, c) - best) < 1e-9 ? 1 : 0;
        return greedyShare * ((1 - eps) * (isBest / nBest) + eps / leftBefore) + (1 - greedyShare) * low;
      };
      let c: number;
      if (p.pos[n] >= 0) {
        c = p.pos[n];
        if (weigh) p.logw += Math.log(likOf(c));
      } else {
        cand.length = 0;
        lik.length = 0;
        let sum = 0;
        for (let x = 0; x < g.cells; x++) {
          if (p.cellNum[x] !== 0 || p.cls[x] !== p.ncls[n]) continue;
          const l = likOf(x);
          cand.push(x);
          lik.push(l);
          sum += l;
        }
        if (cand.length === 0) {
          // Inconsistent class bookkeeping (should not happen): place anywhere free.
          for (let x = 0; x < g.cells; x++) if (p.cellNum[x] === 0) cand.push(x);
          c = cand[Math.floor(rng() * cand.length)];
        } else {
          let r = rng() * sum;
          let j = 0;
          while (j < cand.length - 1 && (r -= lik[j]) > 0) j++;
          c = cand[j];
          if (weigh) p.logw += Math.log(sum / cand.length);
        }
        p.pos[n] = c;
        p.cellNum[c] = n;
      }
      for (const l of g.cellLines[c]) if (++p.marks[l] === g.size) p.done++;
      p.calledCell[c] = 1;
      if (p.done !== lines) p.logw -= 12;
    }
    this.maybeResample(rng);
  }

  private maybeResample(rng: Rng): void {
    const ps = this.parts;
    let mx = -Infinity;
    for (const p of ps) mx = Math.max(mx, p.logw);
    const w = ps.map((p) => Math.exp(p.logw - mx));
    const sum = w.reduce((a, b) => a + b, 0);
    const ess = (sum * sum) / w.reduce((a, b) => a + b * b, 0);
    if (ess >= ps.length / 3) return;
    const out: Particle[] = [];
    for (let i = 0; i < ps.length; i++) {
      let r = rng() * sum;
      let j = 0;
      while (j < ps.length - 1 && (r -= w[j]) > 0) j++;
      const s = ps[j];
      out.push({ pos: s.pos.slice(), cellNum: s.cellNum.slice(), cls: s.cls, ncls: s.ncls, marks: s.marks.slice(), done: s.done, logw: 0, calledCell: s.calledCell.slice() });
    }
    this.parts = out;
  }

  /** A full board drawn from the filter: a weighted particle, its empty cells filled at random within their class. */
  draw(rng: Rng, calledFlags: Uint8Array): number[] {
    const g = this.g;
    const ps = this.parts;
    let mx = -Infinity;
    for (const p of ps) mx = Math.max(mx, p.logw);
    const w = ps.map((p) => Math.exp(p.logw - mx));
    let r = rng() * w.reduce((a, b) => a + b, 0);
    let j = 0;
    while (j < ps.length - 1 && (r -= w[j]) > 0) j++;
    const p = ps[j];
    const layout = new Array<number>(g.cells).fill(0);
    const pendingByCls: number[][] = [[], []];
    for (let n = 1; n <= g.max; n++) {
      if (calledFlags[n] || (this.model.prior === 'pattern' && p.pos[n] >= 0)) layout[p.pos[n]] = n;
      else pendingByCls[p.ncls[n]].push(n);
    }
    const freeByCls: number[][] = [[], []];
    for (let c = 0; c < g.cells; c++) if (layout[c] === 0) freeByCls[p.cls[c]].push(c);
    for (const k of [0, 1]) {
      const nums = shuffleWith(pendingByCls[k], rng);
      freeByCls[k].forEach((c, i) => (layout[c] = nums[i] ?? 0));
    }
    // Fallback if classes did not balance: fill any holes with whatever is left.
    if (layout.includes(0)) {
      const used = new Set(layout);
      const rest = shuffleWith(Array.from({ length: g.max }, (_, i) => i + 1).filter((n) => !used.has(n)), rng);
      for (let c = 0; c < g.cells; c++) if (layout[c] === 0) layout[c] = rest.pop()!;
    }
    return layout;
  }
}

// ---------------------------------------------------------------------------
// Reference player (fair) and the all-seeing variant
// ---------------------------------------------------------------------------

class RefPlayer implements Controller {
  private filters: (OppFilter | null)[];
  private models: Model[];
  constructor(
    private ctx: GameCtx,
    private cfg: RefCfg,
    private rng: Rng,
    private allSeeing: boolean,
    private self: number,
  ) {
    const n = ctx.ids.length;
    this.models = Array.from({ length: n }, (_, i) => (i === 0 ? { prior: 'random', policy: 'greedy', eps: 0 } : modelOf(ctx, i, allSeeing ? { ...cfg, model: 'true' } : cfg)));
    this.filters = Array.from({ length: n }, (_, i) => (i === 0 || allSeeing ? null : new OppFilter(ctx.g, this.models[i], cfg.particles, rng, cfg.infer !== false)));
  }

  private called: number[] = [];

  onCall(n: number, by: number, lines: number[]): void {
    const g = this.ctx.g;
    const left = uncalled(g, this.called);
    const rank = left.indexOf(n);
    this.filters.forEach((f, i) => f?.update(n, by === i, lines[i], rank, left.length, this.rng));
    this.called.push(n);
  }

  choose(called: number[], _calls: CallEntry[], lines: number[]): number {
    const { g, order, layouts } = this.ctx;
    const nP = order.length;
    const left = uncalled(g, called);
    if (left.length === 1) return left[0];
    const flags = new Uint8Array(g.nn);
    for (const x of called) flags[x] = 1;
    const me = brdOf(g, layouts[0], called);
    // Immediate win alone first.
    for (const x of left) {
      const b = cloneBrd(me);
      markBrd(g, b, x);
      if (b.done >= g.ltw) return x;
    }
    // Draw the board sets once; reuse them for every candidate (common random numbers).
    const W = this.cfg.worlds;
    const worlds: Brd[][] = [];
    for (let w = 0; w < W; w++) {
      worlds.push(
        order.map((i) => {
          if (i === 0) return me;
          if (this.allSeeing) return brdOf(g, layouts[i], called);
          return brdOf(g, this.filters[i]!.draw(this.rng, flags), called);
        }),
      );
    }
    const models = order.map((i) => this.models[i]);
    const usAt = order.indexOf(0);
    const seeds = Array.from({ length: W }, () => Math.floor(this.rng() * 2 ** 31));
    let bestV = -Infinity;
    let pick = left[0];
    let ties = 0;
    const leftLen = left.length;
    void lines;
    for (const x of left) {
      let v = 0;
      for (let w = 0; w < W; w++) v += rollout(g, worlds[w], models, usAt, flags, leftLen, x, seededRng(seeds[w]));
      if (v > bestV + 1e-9) {
        bestV = v;
        pick = x;
        ties = 1;
      } else if (v > bestV - 1e-9 && this.rng() * ++ties < 1) pick = x;
    }
    return pick;
  }
}

/**
 * Plays the game out once: `first` is our call now; then seats in `order`
 * (models[] in turn order, us at usAt) call until someone has won. Our
 * rollout policy is greedy on our own board. Returns our win share.
 */
function rollout(g: Geo, boards0: Brd[], models: Model[], usAt: number, flags0: Uint8Array, left0: number, first: number, rng: Rng): number {
  const boards = boards0.map(cloneBrd);
  const flags = flags0.slice();
  const nP = boards.length;
  let left = left0;
  let x = first;
  let seat = usAt;
  for (;;) {
    flags[x] = 1;
    left--;
    let won = 0;
    let weWon = false;
    for (let i = 0; i < nP; i++) {
      markBrd(g, boards[i], x);
      if (boards[i].done >= g.ltw) {
        won++;
        if (i === usAt) weWon = true;
      }
    }
    if (won) return weWon ? 1 / won : 0;
    if (left === 0) return 0;
    seat = (seat + 1) % nP;
    const m = models[seat];
    const b = boards[seat];
    let pol: Policy = m.policy;
    if (seat === usAt) pol = 'greedy';
    else if (pol === 'biased') pol = rng() < 0.5 ? 'greedy' : 'low';
    else if (pol === 'greedy' && rng() < m.eps) pol = 'uniform';
    if (pol === 'uniform') {
      let k = Math.floor(rng() * left);
      for (let n = 1; n <= g.max; n++) if (!flags[n] && k-- === 0) {
        x = n;
        break;
      }
    } else if ((pol as string) === 'low') {
      let k = Math.min(left - 1, Math.floor(-1.5 * Math.log(1 - rng())));
      for (let n = 1; n <= g.max; n++) if (!flags[n] && k-- === 0) {
        x = n;
        break;
      }
    } else {
      let best = -Infinity;
      let t = 0;
      for (let n = 1; n <= g.max; n++) {
        if (flags[n]) continue;
        const s = cellScore(g, b.marks, b.done, b.pos[n]);
        if (s > best + 1e-9) {
          best = s;
          x = n;
          t = 1;
        } else if (s > best - 1e-9 && rng() * ++t < 1) x = n;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Experiments
// ---------------------------------------------------------------------------

const bot = (level: Level): Opp => ({ kind: 'bot', level });
const H = { biased: { kind: 'biased' } as Opp, random: { kind: 'random' } as Opp, lazy: { kind: 'lazy' } as Opp };
const rep = (o: Opp, k: number) => Array.from({ length: k }, () => o);

export interface Experiment {
  tables: Table[];
  variants: Us[];
}

const OPP_KINDS: [string, Opp][] = [
  ['easy', bot('easy')],
  ['normal', bot('normal')],
  ['hard', bot('hard')],
  ['lethal', bot('lethal')],
  ['biased', H.biased],
  ['random', H.random],
  ['lazy', H.lazy],
];

function gridTables(sizes: BoardSize[], players: number[]): Table[] {
  const out: Table[] = [];
  for (const size of sizes) for (const p of players) for (const [name, o] of OPP_KINDS) out.push({ name: `${size}x${size} ${p}p vs ${p - 1} ${name}`, size, opponents: rep(o, p - 1) });
  return out;
}

const REF: RefCfg = { worlds: 200, particles: 200, model: 'true' };
const lethal: Us = { name: 'lethal', kind: 'bot', level: 'lethal' };

const MIXED: Table[] = [
  { name: '5x5 2p vs hard', size: 5, opponents: [bot('hard')] },
  { name: '5x5 2p vs lethal', size: 5, opponents: [bot('lethal')] },
  { name: '5x5 2p vs biased', size: 5, opponents: [H.biased] },
  { name: '5x5 2p vs random', size: 5, opponents: [H.random] },
  { name: '5x5 4p vs lethal, hard, biased', size: 5, opponents: [bot('lethal'), bot('hard'), H.biased] },
  { name: '5x5 4p vs 3 biased', size: 5, opponents: rep(H.biased, 3) },
  { name: '5x5 4p vs 3 hard', size: 5, opponents: rep(bot('hard'), 3) },
  { name: '5x5 8p vs lethal, 2 hard, normal, biased, lazy, random', size: 5, opponents: [bot('lethal'), bot('hard'), bot('hard'), bot('normal'), H.biased, H.lazy, H.random] },
  { name: '6x6 2p vs lethal', size: 6, opponents: [bot('lethal')] },
  { name: '6x6 2p vs biased', size: 6, opponents: [H.biased] },
  { name: '6x6 4p vs lethal, hard, biased', size: 6, opponents: [bot('lethal'), bot('hard'), H.biased] },
  { name: '5x5 4p vs 3 lazy', size: 5, opponents: rep(H.lazy, 3) },
  { name: '5x5 4p vs 3 lethal', size: 5, opponents: rep(bot('lethal'), 3) },
];

export const EXPERIMENTS: Record<string, Experiment> = {
  /** Lethal reading the public bot badges vs the same bot without them (LethalOptions.badges: false). */
  badges: {
    tables: [...gridTables([5, 6], [2, 4, 8]), ...MIXED.filter((t) => t.opponents.some((o, i, a) => a.findIndex((x) => x.kind !== o.kind || (x.kind === 'bot' && o.kind === 'bot' && x.level !== o.level)) >= 0))],
    variants: [
      lethal,
      { name: 'lethal-nobadge', kind: 'lethal', opts: { badges: false } },
    ],
  },
  /** Where lethal stands: lethal vs every level and human-like caller, 2/4/8 players, both sizes; easy and hard in the same seat for the spread. */
  baseline: { tables: gridTables([5, 6], [2, 4, 8]), variants: [lethal, { name: 'easy', kind: 'bot', level: 'easy' }, { name: 'hard', kind: 'bot', level: 'hard' }] },
  /** The fair ceiling: the reference player and its ablations against lethal on the same deals. */
  ceiling: {
    tables: MIXED,
    variants: [
      lethal,
      { name: 'ref', kind: 'ref', cfg: REF },
      { name: 'all-seeing', kind: 'god', worlds: 300, layout: 'exploit' },
      { name: 'ref-blind', kind: 'ref', cfg: { ...REF, model: 'blind' } },
      { name: 'ref-noinfer', kind: 'ref', cfg: { ...REF, infer: false } },
      { name: 'ref-noprior', kind: 'ref', cfg: { ...REF, prior: false } },
      { name: 'ref-x20', kind: 'ref', cfg: { ...REF, worlds: 4000 } },
      { name: 'ref-early+lethal', kind: 'hybrid', early: { name: 'ref', kind: 'ref', cfg: REF }, late: lethal, at: 15 },
      { name: 'lethal+ref-late', kind: 'hybrid', early: lethal, late: { name: 'ref', kind: 'ref', cfg: REF }, at: 15 },
    ],
  },
  /** Layout at setup against bots: lethal and ref with the 'anti' board (late numbers on the line set). */
  layout: {
    tables: MIXED.filter((t) => t.opponents.some((o) => o.kind === 'bot')),
    variants: [lethal, { name: 'lethal-anti', kind: 'bot', level: 'lethal', layout: 'anti' }, { name: 'lethal-random', kind: 'bot', level: 'lethal', layout: 'random' }, { name: 'ref-anti', kind: 'ref', cfg: REF, layout: 'anti' }],
  },
  /** One-on-one against a bot: lethal's own board ('auto' = 'edge' here) against the other layouts, now that both seats read the badges. */
  layout1v1: {
    tables: [5, 6].flatMap((size) => (['hard', 'lethal'] as const).map((l) => ({ name: `${size}x${size} 2p vs ${l}`, size: size as BoardSize, opponents: [bot(l)] }))),
    variants: (['auto', 'exploit', 'random', 'anti'] as const).map((layout) => ({ name: `lethal-${layout}`, kind: 'bot' as const, level: 'lethal' as const, layout })),
  },
  /** Rooms as they are in the app: at least one person, who starts from a random board. 'skilled' calls like a bot of that level. */
  people: {
    tables: ([5, 6] as BoardSize[]).flatMap((size) => {
      const n: Opp = { kind: 'skilled', level: 'normal' };
      const h: Opp = { kind: 'skilled', level: 'hard' };
      const t = (name: string, opponents: Opp[]): Table => ({ name: `${size}x${size} ${name}`, size, opponents });
      return [
        t('2p vs normal person', [n]), t('2p vs sharp person', [h]), t('2p vs biased', [H.biased]),
        t('4p vs 3 normal people', rep(n, 3)), t('4p vs 3 biased', rep(H.biased, 3)),
        t('3p: person + hard', [n, bot('hard')]), t('3p: person + lethal', [n, bot('lethal')]), t('3p: biased + hard', [H.biased, bot('hard')]),
        t('4p: person + 2 hard', [n, bot('hard'), bot('hard')]), t('4p: 2 people + hard', [n, n, bot('hard')]),
      ];
    }),
    variants: [
      ...(['auto', 'exploit', 'edge', 'random', 'anti'] as const).map((layout) => ({ name: `lethal-${layout}`, kind: 'bot' as const, level: 'lethal' as const, layout })),
      { name: 'ref', kind: 'ref', cfg: REF },
      { name: 'all-seeing', kind: 'god', worlds: 300, layout: 'exploit' },
    ],
  },
  /** Lethal's budget: unlimited vs live 20 ms vs a phone-like 5 ms vs 8 samples. */
  budget: {
    tables: MIXED,
    variants: [
      { name: 'lethal-inf', kind: 'lethal', opts: { budgetMs: Infinity } },
      lethal,
      { name: 'lethal-5ms', kind: 'lethal', opts: { budgetMs: 5 } },
      { name: 'lethal-8s', kind: 'lethal', opts: { budgetMs: Infinity, maxSamples: 8 } },
    ],
  },
  /** God mode: no advice (lethal) vs v1 vs v2 (live settings) vs deeper v2 vs the all-seeing rollout search, holder on a random board. */
  god5: {
    tables: MIXED.filter((t) => t.size === 5),
    variants: [
      { name: 'lethal', kind: 'bot', level: 'lethal', layout: 'random' },
      { name: 'v1', kind: 'v1' },
      { name: 'v2', kind: 'v2', search: { budgetMs: Infinity, maxRollouts: 6000 } },
      { name: 'v2-deep', kind: 'v2', search: { budgetMs: Infinity, maxRollouts: 60000, dpMaxLeft: 18, dpMaxStates: 4_000_000 } },
      { name: 'god-rollouts', kind: 'god', worlds: 300 },
      { name: 'v2swap', kind: 'v2', search: { budgetMs: Infinity, maxRollouts: 6000 }, swaps: true },
      { name: 'swapmax', kind: 'swapmax', search: { budgetMs: Infinity, maxRollouts: 6000 } },
    ],
  },
  /** God mode on 6x6, where only v1 runs today. */
  god6: {
    tables: MIXED.filter((t) => t.size === 6),
    variants: [
      { name: 'lethal', kind: 'bot', level: 'lethal', layout: 'random' },
      { name: 'v1', kind: 'v1' },
      { name: 'god-rollouts', kind: 'god', worlds: 300 },
    ],
  },
};
