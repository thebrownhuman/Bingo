/**
 * God mode suggestions, second engine: a search over the rest of the game
 * with every board known. Pure, no Node APIs, no I/O, randomness only from a
 * seed, so it runs the same in a worker thread, in tests and in the bench.
 *
 * The question it answers, on the holder's turn: which number gives the
 * holder the best chance to win (alone, or as a co-winner, which counts a
 * little less: CO_WIN_VALUE), given how every other seat will call?
 *
 * 1. Decisive moves first (instant, no search). A number that wins for the
 *    holder alone, then one that wins together with someone (a co-win). With
 *    the swap switch on, a short swap plan that completes the board (it
 *    wins on the next call), or swaps and then a call that wins alone (see
 *    `swapPlan`).
 *
 * 2. How the others call (`SeatModel`): every seat's next call is a
 *    probability distribution over the numbers left, worked out from its own
 *    board (which we see) and the numbers called so far:
 *      - easy bots call uniformly at random (exactly their code);
 *      - normal bots call greedily on their board: an immediate win, then
 *        lines completed, then progress on the nearest lines, random among
 *        ties (exactly `normal`'s scoring);
 *      - hard and lethal bots are modelled as mostly greedy with some spread
 *        (BOT_MODELS, fitted with `npm run god:fit` on their real
 *        calls in simulated games). Their real code reads the call history
 *        and samples, which a search over thousands of positions cannot
 *        afford; their calls are close to greedy on their own board anyway;
 *      - people (and guests) use HUMAN_MODEL: a mixture of a greedy caller,
 *        a "line chaser" (likes numbers on the lines they are furthest on,
 *        softly), a reach for low numbers, and plain noise. The mixture is a
 *        prior: from each person's own calls this game (we know their board,
 *        so we can tell a greedy call from a low one) we fit the mixture
 *        weights per person (`fitHuman`), so a player who always calls the
 *        lowest number left is soon predicted to do exactly that.
 *
 * 3. Endgame, exactly (`solveExact`): with DP_MAX_LEFT numbers or fewer
 *    left, an expectimax over every subset of them. The state is the set of
 *    numbers called since now; whose turn it is follows from its size. The
 *    holder's turns take the best child, everyone else's average over their
 *    distribution, and a position where someone has 5 lines is a leaf. The
 *    whole tree up to the end of the game is solved, so `best` is optimal
 *    against the models and the value is the holder's exact win chance
 *    under them. Children a model gives less than PRUNE_P are skipped. It
 *    gets EXACT_SHARE of the time budget and at most DP_MAX_STATES states;
 *    past either it gives way to the rollouts below.
 *
 * 4. Earlier (`searchRollouts`): Monte Carlo. For each candidate, play the
 *    game out many times: the others sample from their models, the holder
 *    plays a fast all-seeing policy (`rolloutPolicy`). Successive halving
 *    spends the rollouts on the candidates still in the running. Never a
 *    number that hands someone the win on the spot while another is left.
 *
 *    Win chance: only from the exact search (well calibrated in the bench)
 *    or a sure win; never from rollouts (they undersell it) nor with swaps
 *    on (the search leaves out the holder's later swaps).
 *
 * 5. `avoid`: the numbers whose call raises the chance that someone else
 *    wins (alone or together with the holder) by at least AVOID_MIN_RISE
 *    over the suggested number, by the same evaluation, worst first, up to
 *    AVOID_CAP. A number that hands someone the win on the spot is always
 *    there. Never contains `best`.
 *
 * Only numbers (and, for a swap, two of the holder's own cells) come out of
 * here: no other board, model or per-player detail.
 *
 * Board sizes. Everything above runs on a 5x5 board (25 cells, 12 lines, 5
 * to win) and a 6x6 one (36 cells, 14 lines, 6 to win, 3003 six-line sets
 * for swap plans); the size comes from the holder's board. 36 cells don't
 * fit a 32-bit mask, so a cell set is two words, as in the lethal bot:
 * cells 0-29 in `lo`, 30-35 in `hi` (30 bits each, never a sign bit). A 5x5
 * board only ever uses `lo`, and gives exactly the answers it gave before
 * the second word (godSearch.golden.test.ts). The bot models were fitted on
 * 5x5 games and are used as they are on 6x6.
 *
 * Teams. In a teams game the holder wins with the whole team: a seat marked
 * `teammate` finishing counts as the holder finishing (S and C below are the
 * holder's team's), only the other team's seats are a threat (L), and the
 * numbers to avoid are those that help the other team. The holder already
 * sees every board, teammates' included, so nothing new is read.
 *
 * Patterns (game/win.pattern.ts, `SearchInput.pattern`). A pattern room's
 * geometry has one single-cell "line" per pattern cell, all of them needed,
 * so every part above (decisive moves, the models, the exact endgame, the
 * rollouts, swap plans and staging) works on the pattern as it is: "lines"
 * are pattern cells, the one winning set is the pattern, and a swap plan
 * moves the holder's marks onto it.
 */
import { boardSizeOfCells, boardSpec } from '../game/board.util';
import { winRule } from '../game/win.pattern';
import { patternedBoards } from '../bot/bot.strategy';
import type { BoardSize, WinPattern } from '../types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SeatModel = 'easy' | 'normal' | 'hard' | 'lethal' | 'human';

export interface SearchSeat {
  userId: string;
  layout: readonly (number | null)[];
  model: SeatModel;
  /** On the holder's team (a teams game): this seat finishing is a win for the holder too. */
  teammate?: boolean;
}

export interface SearchCall {
  number: number;
  byUserId: string;
  auto?: boolean;
}

export interface SearchInput {
  holderId: string;
  /** Players still in the game, in turn order (the holder among them). */
  seats: readonly SearchSeat[];
  /** The call log so far, in order. */
  calls: readonly SearchCall[];
  /** The holder's swap switch is on: swap plans may be suggested. */
  swaps?: boolean;
  /**
   * The most swaps a plan may take now: what the swap rate limit (and, on
   * the holder's turn, the turn's time) lets the holder make before the next
   * call. Default SWAP_PLAN_MAX.
   */
  swapMax?: number;
  /**
   * It is the holder's turn (the default). Off the turn the holder cannot
   * call: only swaps come out (a plan that completes the board, which wins
   * on the next call, or a staging step), never a number.
   */
  onTurn?: boolean;
  /** Off the turn: the player whose call comes next (for the bait, see `stageStep`). */
  toCall?: string;
  /** The room's winning pattern; missing means Classic. */
  pattern?: WinPattern;
  /**
   * Stage the board (the swap planner, see `stageStep`): between wins, keep
   * the holder's marks on a smallest winning line set, so the board
   * completes at the earliest call any board can (16 on 5x5), and pick calls
   * for safety (least chance a rival finishes) rather than for the holder's
   * own lines, which swaps make up anyway.
   */
  stage?: boolean;
}

export interface SearchOptions {
  /** Wall-clock budget for the rollout search (the exact endgame is bounded by DP_MAX_STATES instead). */
  budgetMs?: number;
  /** Hard cap on rollouts (all candidates together): the bench uses it for reproducible runs. */
  maxRollouts?: number;
  /** Exact endgame at or below this many numbers left. */
  dpMaxLeft?: number;
  /** The exact endgame gives up (and rollouts take over) past this many positions. */
  dpMaxStates?: number;
  /** Largest swap plan worth suggesting. */
  swapPlanMax?: number;
  /** Rollouts: how much the holder's policy minds feeding the others. */
  rolloutFeed?: number;
  /** People are fitted from HUMAN_MODEL alone, as before the patterned-board prior (bench A/B). */
  plainHumanPrior?: boolean;
  seed?: number;
  now?: () => number;
}

export interface SwapTip {
  /** Two of the holder's own cells (0-24, or 0-35 on 6x6) to swap. */
  a: number;
  b: number;
  /** Swaps left in the plan, this one included. */
  left: number;
  /** The plan wins: the board completes (and wins on the next call) or a call after it wins. False for a staging step. */
  wins: boolean;
}

export interface SearchResult {
  best: number | null;
  avoid: number[];
  /**
   * The holder's chance to win (alone or together) after calling `best`, per
   * the models. Only from the exact search (measured well calibrated) or a
   * sure win; null otherwise: rollout estimates run low, because the
   * rollout holder plays worse than the real search does later on; and
   * with swaps on, as the search does not count the holder's later swaps
   * (measured: 45% predicted, 72% won).
   */
  winChance: number | null;
  /** A swap to make before calling, or null. */
  swap: SwapTip | null;
  /**
   * How much `winChance` beats the next best number's (0-1), when both come
   * from the exact search; null otherwise.
   */
  gain: number | null;
  method: 'none' | 'win' | 'swap' | 'stage' | 'exact' | 'rollouts';
  /** Search effort, for the bench and logs. */
  work: number;
}

// ---------------------------------------------------------------------------
// Tunables (chosen with the bench: npm run god:bench)
// ---------------------------------------------------------------------------

/** A co-win's worth against a win alone. */
export const CO_WIN_VALUE = 0.9;
/** 16 left (9 called) is ~30-60k states, ~20-40 ms here; 17 doubles that. */
export const DP_MAX_LEFT = 16;
export const DP_MAX_STATES = 400_000;
export const BUDGET_MS = 90;
export const MAX_ROLLOUTS = 6_000;
/** The exact endgame may use this share of BUDGET_MS before rollouts take over. */
const EXACT_SHARE = 0.6;
/** Children an opponent model gives less than this are not searched. */
const PRUNE_P = 0.002;
export const AVOID_CAP = 6;
/** How much more likely someone else must be to win after a number, than after `best`, for it to be avoided. */
export const AVOID_MIN_RISE = 0.04;
/** Rollouts: the extra rise needed per unit of standard error, so a noisy estimate isn't avoided on luck. */
const AVOID_SE_FACTOR = 2;
export const SWAP_PLAN_MAX = 3;

/** Mixture weights of a seat's calling model. Each sums to 1. */
export interface ModelWeights {
  /** Exactly `normal`'s greedy pick (random among ties). */
  greedy: number;
  /** Softly towards numbers on the lines furthest along: P ∝ e^(CHASE_BETA * best line's marks after the call). */
  chase: number;
  /** The k-th lowest number left, P ∝ e^(-k / LOW_SPREAD). */
  low: number;
  /** Any number left. */
  uniform: number;
}

/**
 * How a person calls, before we have seen them: the prior for `fitHuman`.
 * Half board-driven (exact greedy or a softer line chase), a fifth reaching
 * for low numbers (many people do), the rest noise.
 */
export const HUMAN_MODEL: ModelWeights = { greedy: 0.3, chase: 0.25, low: 0.2, uniform: 0.25 };
/** How strongly the prior holds against a person's own calls (a Dirichlet concentration). */
export const HUMAN_PRIOR_STRENGTH = 3;
const CHASE_BETA = 2;
const LOW_SPREAD = 1.5;

/**
 * Bots: exact where their code is simple, fitted on their real calls where it isn't.
 * hard and lethal: `npm run god:fit`, pooled over 2/4/8 players, both board
 * sizes and both table kinds, with the bots seeing each other's public
 * badges as in a live room (Lethal v2 reads them). Refit when a bot changes.
 */
export const BOT_MODELS: Readonly<Record<Exclude<SeatModel, 'human'>, ModelWeights>> = {
  easy: { greedy: 0, chase: 0, low: 0, uniform: 1 },
  normal: { greedy: 1, chase: 0, low: 0, uniform: 0 },
  hard: { greedy: 0.97, chase: 0.025, low: 0, uniform: 0.005 },
  lethal: { greedy: 0.35, chase: 0.62, low: 0, uniform: 0.03 },
};

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Cells 0..LO_BITS-1 go in a set's `lo` word, the rest (6x6 only) in `hi`. */
const LO_BITS = 30;

/** One board size's lines and line combinations, as two-word cell masks. Built once per size. */
interface Geo {
  size: number;
  pattern: WinPattern;
  /** Cells per line: `size` in Classic, 1 for a pattern's single-cell lines. */
  lineLen: Int8Array;
  cells: number;
  /** The highest number (25 or 36). */
  max: number;
  /** max + 1: arrays indexed by number. */
  nn: number;
  toWin: number;
  /** How many lines (12 or 14). */
  nl: number;
  lineLo: Int32Array;
  lineHi: Int32Array;
  /** Lines through each cell: cellLines[cellStart[c] .. cellStart[c + 1]). */
  cellStart: Int8Array;
  cellLines: Int8Array;
  /** Every set of `toWin` lines, as the cell mask of its union. */
  comboLo: Int32Array;
  comboHi: Int32Array;
  /** The fewest cells a win can take (16 on 5x5, 24 on 6x6)... */
  minUnion: number;
  /** ...and the line sets whose union is that small (indexes into combo*). */
  minCombos: Int32Array;
}

const loBit = (cell: number) => (cell < LO_BITS ? 1 << cell : 0);
const hiBit = (cell: number) => (cell < LO_BITS ? 0 : 1 << (cell - LO_BITS));

const GEOS = new Map<string, Geo>();

function geo(size: BoardSize, pattern: WinPattern = 'classic'): Geo {
  const key = `${size}:${pattern}`;
  let g = GEOS.get(key);
  if (g) return g;
  const spec = boardSpec(size);
  const rule = winRule(size, pattern);
  const lines = rule.lines;
  const nl = lines.length;
  const lineLo = Int32Array.from(lines.map((line) => line.reduce((m, c) => m | loBit(c), 0)));
  const lineHi = Int32Array.from(lines.map((line) => line.reduce((m, c) => m | hiBit(c), 0)));
  const cellStart = new Int8Array(spec.cells + 1);
  const ids: number[] = [];
  for (let c = 0; c < spec.cells; c++) {
    cellStart[c] = ids.length;
    for (let l = 0; l < nl; l++) if (lines[l].includes(c)) ids.push(l);
  }
  cellStart[spec.cells] = ids.length;
  const comboLo: number[] = [];
  const comboHi: number[] = [];
  const pick = (start: number, k: number, lo: number, hi: number) => {
    if (k === rule.need) {
      comboLo.push(lo);
      comboHi.push(hi);
      return;
    }
    // Stop when too few lines are left (a pattern needs every one of its cells).
    for (let l = start; l <= nl - (rule.need - k); l++) pick(l + 1, k + 1, lo | lineLo[l], hi | lineHi[l]);
  };
  pick(0, 0, 0, 0);
  const unionSize = comboLo.map((lo, c) => popcount(lo) + popcount(comboHi[c]));
  const minUnion = Math.min(...unionSize);
  g = {
    size,
    pattern,
    lineLen: Int8Array.from(lines.map((line) => line.length)),
    cells: spec.cells,
    max: spec.max,
    nn: spec.max + 1,
    toWin: rule.need,
    nl,
    lineLo,
    lineHi,
    cellStart,
    cellLines: Int8Array.from(ids),
    comboLo: Int32Array.from(comboLo),
    comboHi: Int32Array.from(comboHi),
    minUnion,
    minCombos: Int32Array.from(unionSize.flatMap((n, c) => (n === minUnion ? [c] : []))),
  };
  GEOS.set(key, g);
  return g;
}

/** The geometry of the board a layout belongs to (36 cells: 6x6, anything else: 5x5) under a pattern (Classic by default). */
function geoOf(layout: readonly (number | null)[], pattern: WinPattern = 'classic'): Geo {
  return geo(boardSizeOfCells(layout.length) ?? 5, pattern);
}

const G5 = geo(5);
/** Arrays indexed by number fit either size. */
const NN_MAX = 37;

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Complete lines in the cell set (lo, hi); a 5x5 set by default. */
export function linesIn(lo: number, hi = 0, g: Geo = G5): number {
  let k = 0;
  for (let l = 0; l < g.nl; l++) if ((lo & g.lineLo[l]) === g.lineLo[l] && (hi & g.lineHi[l]) === g.lineHi[l]) k++;
  return k;
}

/** Lines completed by adding `cell` to the set (lo, hi) (cell not in it). */
function gainAt(g: Geo, lo: number, hi: number, cell: number): number {
  if (cell < LO_BITS) lo |= 1 << cell;
  else hi |= 1 << (cell - LO_BITS);
  const { lineLo, lineHi, cellLines } = g;
  let n = 0;
  for (let k = g.cellStart[cell], end = g.cellStart[cell + 1]; k < end; k++) {
    const l = cellLines[k];
    if ((lo & lineLo[l]) === lineLo[l] && (hi & lineHi[l]) === lineHi[l]) n++;
  }
  return n;
}

/** Index m + 1 for a line at m marks; 5 only comes up on a 6x6 board (as in bot.strategy.ts). */
const SHAPE = [0, 1, 3, 9, 27, 81];

/**
 * `normal`'s score for calling the number in `cell` (see bot.strategy.ts):
 * a win, then lines, then progress on the nearest lines, then the cell's
 * line count as a hair's tie-break. `marks` = per-line marks on that board.
 */
function greedyScore(g: Geo, marks: Int8Array, done: number, cell: number): number {
  let gain = 0;
  let shape = 0;
  const end = g.cellStart[cell + 1];
  for (let k = g.cellStart[cell]; k < end; k++) {
    const l = g.cellLines[k];
    const m = marks[l];
    if (m === g.lineLen[l] - 1) gain++;
    else shape += SHAPE[m + 1];
  }
  return (done + gain >= g.toWin ? 1e6 : 0) + gain * 1000 + shape + (end - g.cellStart[cell]) * 0.01;
}

/** The line chaser's preference: marks of the best line through the cell after the call, +3 for a win. */
function chaseLevel(g: Geo, marks: Int8Array, done: number, cell: number): number {
  let best = 0;
  let gain = 0;
  for (let k = g.cellStart[cell]; k < g.cellStart[cell + 1]; k++) {
    const l = g.cellLines[k];
    const m = marks[l] + 1;
    if (m > best) best = m;
    if (m === g.lineLen[l]) gain++;
  }
  return best + (done + gain >= g.toWin ? 3 : 0);
}

function fillMarks(g: Geo, lo: number, hi: number, marks: Int8Array): number {
  let done = 0;
  const { lineLo, lineHi, lineLen } = g;
  if (hi === 0) {
    for (let l = 0; l < g.nl; l++) {
      const m = popcount(lo & lineLo[l]);
      marks[l] = m;
      if (m === lineLen[l]) done++;
    }
    return done;
  }
  for (let l = 0; l < g.nl; l++) {
    const m = popcount(lo & lineLo[l]) + popcount(hi & lineHi[l]);
    marks[l] = m;
    if (m === lineLen[l]) done++;
  }
  return done;
}

const LOW_W = Float64Array.from({ length: NN_MAX }, (_, r) => Math.exp(-r / LOW_SPREAD));
const CHASE_W = Float64Array.from({ length: 10 }, (_, v) => Math.exp(CHASE_BETA * v));

/**
 * One seat's call distribution over `n` numbers (ascending, cells on this
 * seat's board in `cells`), into `out`. `marks`/`done` describe its board.
 */
function modelDist(g: Geo, w: ModelWeights, cells: ArrayLike<number>, n: number, marks: Int8Array, done: number, out: Float64Array, scratch: Float64Array): void {
  const u = w.uniform / n;
  for (let i = 0; i < n; i++) out[i] = u;
  if (w.low > 0) {
    let z = 0;
    for (let i = 0; i < n; i++) z += LOW_W[i];
    const f = w.low / z;
    for (let i = 0; i < n; i++) out[i] += f * LOW_W[i];
  }
  if (w.greedy > 0) {
    let best = -Infinity;
    let ties = 0;
    for (let i = 0; i < n; i++) {
      const s = greedyScore(g, marks, done, cells[i]);
      scratch[i] = s;
      if (s > best + 1e-9) {
        best = s;
        ties = 1;
      } else if (s > best - 1e-9) ties++;
    }
    const f = w.greedy / ties;
    for (let i = 0; i < n; i++) if (scratch[i] > best - 1e-9) out[i] += f;
  }
  if (w.chase > 0) {
    let z = 0;
    for (let i = 0; i < n; i++) {
      const e = CHASE_W[chaseLevel(g, marks, done, cells[i])];
      scratch[i] = e;
      z += e;
    }
    const f = w.chase / z;
    for (let i = 0; i < n; i++) out[i] += f * scratch[i];
  }
}

/** Marked set (lo, hi) of the cells holding `called` numbers, given number -> cell. */
function markedOf(pos: Int8Array, called: Iterable<number>): [number, number] {
  let lo = 0;
  let hi = 0;
  for (const x of called) {
    const c = pos[x];
    if (c < 0) continue;
    lo |= loBit(c);
    hi |= hiBit(c);
  }
  return [lo, hi];
}

/**
 * The probability each pure component (greedy, chase, low, uniform) gives
 * the call of `number` on this board after `calledBefore`. For fitting.
 */
export function callComponents(layout: readonly (number | null)[], calledBefore: readonly number[], number: number): [number, number, number, number] {
  const g = geoOf(layout);
  const pos = positionsOf(g, layout);
  const called = new Uint8Array(g.nn);
  for (const x of calledBefore) called[x] = 1;
  const [lo, hi] = markedOf(pos, calledBefore);
  const cells = new Int8Array(g.nn);
  let n = 0;
  let idx = -1;
  for (let x = 1; x <= g.max; x++) {
    if (called[x]) continue;
    if (x === number) idx = n;
    cells[n++] = pos[x];
  }
  const marks = new Int8Array(g.nl);
  const done = fillMarks(g, lo, hi, marks);
  const p = new Float64Array(g.nn);
  const scratch = new Float64Array(g.nn);
  const out: number[] = [];
  for (const k of ['greedy', 'chase', 'low', 'uniform'] as const) {
    modelDist(g, { greedy: 0, chase: 0, low: 0, uniform: 0, [k]: 1 } as ModelWeights, cells, n, marks, done, p, scratch);
    out.push(p[idx]);
  }
  return out as [number, number, number, number];
}

// ---------------------------------------------------------------------------
// Fitting a person's mixture from their own calls
// ---------------------------------------------------------------------------

/** Grid over the mixture simplex, in steps of 0.1, for the per-person posterior. */
const HUMAN_GRID: readonly ModelWeights[] = (() => {
  const out: ModelWeights[] = [];
  const steps = 10;
  for (let g = 0; g <= steps; g++)
    for (let c = 0; c <= steps - g; c++)
      for (let l = 0; l <= steps - g - c; l++) {
        const u = steps - g - c - l;
        out.push({ greedy: g / steps, chase: c / steps, low: l / steps, uniform: u / steps });
      }
  return out;
})();
/** Floor on every grid point's call probability, so one surprise call never rules a mixture out. */
const LIKELIHOOD_FLOOR = 0.02;

/**
 * A board typed in order (1..25 by rows, by columns, snaking, reversed: the
 * `hard` bot's PATTERNED_LAYOUTS): its owner did not bother to arrange a
 * board, and in the bench such players call greedily on it. The holder sees
 * the board, so this is no new information.
 */
export function isPatterned(layout: readonly (number | null)[]): boolean {
  const size = boardSizeOfCells(layout.length);
  if (!size) return false;
  return patternedBoards(size).some((p) => p.every((n, c) => layout[c] === n));
}

/** The prior for a person on a patterned board: mostly greedy (see `isPatterned`). */
export const PATTERNED_MODEL: ModelWeights = { greedy: 0.7, chase: 0.1, low: 0.05, uniform: 0.15 };
/** The prior's strength once every call a person made was a greedy pick: their own calls soon decide. */
export const GREEDY_PRIOR_STRENGTH = 1;

/**
 * Posterior-mean mixture weights for one person, from their non-auto calls
 * this game, with a Dirichlet prior: HUMAN_MODEL at HUMAN_PRIOR_STRENGTH,
 * PATTERNED_MODEL for a patterned board, and GREEDY_PRIOR_STRENGTH once all
 * their calls were greedy picks. `plain` keeps HUMAN_MODEL at full strength
 * (the fit before those two, for the bench).
 */
export function fitHuman(layout: readonly (number | null)[], calls: readonly SearchCall[], userId: string, prior?: ModelWeights, plain = false, pattern: WinPattern = 'classic'): ModelWeights {
  const g = geoOf(layout, pattern);
  const pos = positionsOf(g, layout);
  const comps = ['greedy', 'chase', 'low', 'uniform'] as const;
  const base = prior ?? (!plain && isPatterned(layout) ? PATTERNED_MODEL : HUMAN_MODEL);
  const called = new Uint8Array(g.nn);
  let lo = 0;
  let hi = 0;
  const marks = new Int8Array(g.nl);
  const cells = new Int8Array(g.nn);
  const p = new Float64Array(g.nn);
  const scratch = new Float64Array(g.nn);
  // Component probabilities of each call actually made, and how many numbers were left.
  const seen: { comp: number[]; n: number }[] = [];
  for (const call of calls) {
    if (call.number < 1 || call.number > g.max || called[call.number]) continue;
    if (call.byUserId === userId && !call.auto && pos[call.number] >= 0) {
      let n = 0;
      let idx = -1;
      for (let x = 1; x <= g.max; x++) {
        if (called[x]) continue;
        if (x === call.number) idx = n;
        cells[n++] = pos[x];
      }
      const done = fillMarks(g, lo, hi, marks);
      const comp = comps.map((k) => {
        modelDist(g, { greedy: 0, chase: 0, low: 0, uniform: 0, [k]: 1 } as ModelWeights, cells, n, marks, done, p, scratch);
        return p[idx];
      });
      seen.push({ comp, n });
    }
    called[call.number] = 1;
    const c = pos[call.number];
    if (c >= 0) {
      lo |= loBit(c);
      hi |= hiBit(c);
    }
  }
  if (seen.length === 0) return { ...base };
  const strength = !plain && seen.every((s) => s.comp[0] > 0) ? GREEDY_PRIOR_STRENGTH : HUMAN_PRIOR_STRENGTH;
  const alpha = comps.map((k) => Math.max(1e-3, base[k] * strength));
  const logPost = HUMAN_GRID.map((w) => comps.reduce((acc, k, i) => acc + (alpha[i] - 1) * Math.log(Math.max(w[k], 0.005)), 0));
  for (const { comp, n } of seen) {
    for (let gi = 0; gi < HUMAN_GRID.length; gi++) {
      const w = HUMAN_GRID[gi];
      const mix = w.greedy * comp[0] + w.chase * comp[1] + w.low * comp[2] + w.uniform * comp[3];
      logPost[gi] += Math.log((1 - LIKELIHOOD_FLOOR) * mix + LIKELIHOOD_FLOOR / n);
    }
  }
  const max = Math.max(...logPost);
  const out = { greedy: 0, chase: 0, low: 0, uniform: 0 };
  let total = 0;
  for (let gi = 0; gi < HUMAN_GRID.length; gi++) {
    const w = Math.exp(logPost[gi] - max);
    total += w;
    for (const k of comps) out[k] += w * HUMAN_GRID[gi][k];
  }
  for (const k of comps) out[k] /= total;
  // Keep a little noise in any case: people surprise.
  const floor = 0.03;
  for (const k of comps) out[k] = out[k] * (1 - floor) + (k === 'uniform' ? floor : 0);
  return out;
}

// ---------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------

function positionsOf(g: Geo, layout: readonly (number | null)[]): Int8Array {
  const pos = new Int8Array(g.nn).fill(-1);
  layout.forEach((n, c) => {
    if (n !== null && n >= 1 && n <= g.max && c < g.cells) pos[n] = c;
  });
  return pos;
}

/** Everything the searches share, for one position. Seat 0 is the holder; the rest follow in turn order. */
interface Position {
  g: Geo;
  P: number;
  /** Numbers left, ascending. */
  rem: Int8Array;
  k: number;
  /** cellOf[s * k + i] = cell of rem[i] on seat s's board. */
  cellOf: Int8Array;
  /** Marked-cell set per seat now: cells 0-29 in `lo0`, 30-35 in `hi0` (always 0 on 5x5). */
  lo0: Int32Array;
  hi0: Int32Array;
  done0: Int8Array;
  weights: ModelWeights[];
  /** 1 for the holder and the holder's teammates: their finish is the holder's win. */
  ally: Uint8Array;
  /** Some seat is not an ally: there is a race at all. */
  rivals: boolean;
}

function buildPosition(input: SearchInput, holderIndex: number, plain = false): Position | null {
  const n = input.seats.length;
  const order = [...input.seats.slice(holderIndex), ...input.seats.slice(0, holderIndex)];
  // Everyone plays the room's size: the holder's board says which.
  const g = geoOf(order[0].layout, input.pattern);
  const called = new Uint8Array(g.nn);
  for (const c of input.calls) if (c.number >= 1 && c.number <= g.max) called[c.number] = 1;
  const remList: number[] = [];
  for (let x = 1; x <= g.max; x++) if (!called[x]) remList.push(x);
  const k = remList.length;
  const cellOf = new Int8Array(n * k);
  const lo0 = new Int32Array(n);
  const hi0 = new Int32Array(n);
  const done0 = new Int8Array(n);
  const ally = new Uint8Array(n);
  const weights: ModelWeights[] = [];
  for (let s = 0; s < n; s++) {
    if (order[s].layout.length !== g.cells) return null; // a board of another size: no plan
    const pos = positionsOf(g, order[s].layout);
    for (let x = 1; x <= g.max; x++) if (pos[x] < 0) return null; // a board with holes: no plan
    let lo = 0;
    let hi = 0;
    for (let x = 1; x <= g.max; x++) if (called[x]) {
      lo |= loBit(pos[x]);
      hi |= hiBit(pos[x]);
    }
    lo0[s] = lo;
    hi0[s] = hi;
    done0[s] = linesIn(lo, hi, g);
    ally[s] = s === 0 || order[s].teammate === true ? 1 : 0;
    for (let i = 0; i < k; i++) cellOf[s * k + i] = pos[remList[i]];
    const model = order[s].model;
    weights.push(model === 'human' ? fitHuman(order[s].layout, input.calls, order[s].userId, undefined, plain, g.pattern) : BOT_MODELS[model]);
  }
  return { g, P: n, rem: Int8Array.from(remList), k, cellOf, lo0, hi0, done0, weights, ally, rivals: ally.some((a) => a === 0) };
}

// ---------------------------------------------------------------------------
// Outcome values
// ---------------------------------------------------------------------------


/**
 * Per candidate: S = P(the holder wins alone), C = P(the holder co-wins),
 * L = P(someone else wins, alone or with the holder). In a teams game "the
 * holder" is the holder's team and "someone else" the other team.
 */
interface Eval {
  S: number;
  C: number;
  L: number;
}

const value = (e: Eval) => e.S + CO_WIN_VALUE * e.C;

// ---------------------------------------------------------------------------
// Exact endgame
// ---------------------------------------------------------------------------

class TooBig extends Error {}

/**
 * Expectimax over every subset of the numbers left; see the header (3).
 * Returns the evaluation of calling each rem[i] now, or throws TooBig past
 * `maxStates` positions or the `deadline` (checked every 2048 positions).
 */
function solveExact(pos: Position, maxStates: number, deadline = Infinity, now: () => number = () => performance.now()): { evals: Eval[]; states: number } {
  const { g, P, k, cellOf, weights, ally } = pos;
  const toWin = g.toWin;
  const size = 1 << k;
  const memoS = new Float32Array(size);
  const memoC = new Float32Array(size);
  const memoL = new Float32Array(size);
  const seen = new Uint8Array(size);
  const masksLo = new Int32Array((k + 1) * P);
  const masksHi = new Int32Array((k + 1) * P);
  const dones = new Int8Array((k + 1) * P);
  masksLo.set(pos.lo0, 0);
  masksHi.set(pos.hi0, 0);
  dones.set(pos.done0, 0);
  let states = 0;
  // Per depth scratch.
  const avail = new Int8Array((k + 1) * k);
  const cells = new Int8Array(k);
  const dist = new Float64Array(k);
  const scratch = new Float64Array(k);
  const marks = new Int8Array(g.nl);
  let rS = 0;
  let rC = 0;
  let rL = 0;

  /** Applies rem[i] at depth d into depth d + 1; returns true if the game ends there (result in rS/rC/rL). */
  const apply = (d: number, i: number): boolean => {
    const from = d * P;
    const to = from + P;
    let holderWon = false;
    let otherWon = false;
    for (let s = 0; s < P; s++) {
      const cell = cellOf[s * k + i];
      const lo = masksLo[from + s];
      const hi = masksHi[from + s];
      const nd = dones[from + s] + gainAt(g, lo, hi, cell);
      if (cell < LO_BITS) {
        masksLo[to + s] = lo | (1 << cell);
        masksHi[to + s] = hi;
      } else {
        masksLo[to + s] = lo;
        masksHi[to + s] = hi | (1 << (cell - LO_BITS));
      }
      dones[to + s] = nd;
      if (nd >= toWin) {
        if (ally[s]) holderWon = true;
        else otherWon = true;
      }
    }
    if (!holderWon && !otherWon) return false;
    rS = holderWon && !otherWon ? 1 : 0;
    rC = holderWon && otherWon ? 1 : 0;
    rL = otherWon ? 1 : 0;
    return true;
  };

  const visit = (state: number, d: number): void => {
    if (++states > maxStates || ((states & 2047) === 0 && now() > deadline)) throw new TooBig();
    const mover = d % P;
    const base = d * k;
    let n = 0;
    for (let i = 0; i < k; i++) if (!(state & (1 << i))) avail[base + n++] = i;
    let S = 0;
    let C = 0;
    let L = 0;
    if (mover === 0) {
      let bestV = -1;
      for (let j = 0; j < n; j++) {
        const i = avail[base + j];
        let s: number, c: number, l: number;
        if (apply(d, i)) {
          s = rS;
          c = rC;
          l = rL;
        } else {
          const next = state | (1 << i);
          if (!seen[next]) visit(next, d + 1);
          s = memoS[next];
          c = memoC[next];
          l = memoL[next];
        }
        const v = s + CO_WIN_VALUE * c;
        if (v > bestV + 1e-12 || (v > bestV - 1e-12 && l < L)) {
          bestV = v;
          S = s;
          C = c;
          L = l;
        }
      }
    } else {
      const from = d * P + mover;
      const done = fillMarks(g, masksLo[from], masksHi[from], marks);
      for (let j = 0; j < n; j++) cells[j] = cellOf[mover * k + avail[base + j]];
      modelDist(g, weights[mover], cells, n, marks, done, dist, scratch);
      let kept = 0;
      for (let j = 0; j < n; j++) if (dist[j] >= PRUNE_P) kept += dist[j];
      // Copy: deeper visits reuse `dist`.
      const probs = new Float64Array(n);
      for (let j = 0; j < n; j++) probs[j] = dist[j] >= PRUNE_P ? dist[j] / kept : 0;
      for (let j = 0; j < n; j++) {
        const p = probs[j];
        if (p === 0) continue;
        const i = avail[base + j];
        if (apply(d, i)) {
          S += p * rS;
          C += p * rC;
          L += p * rL;
        } else {
          const next = state | (1 << i);
          if (!seen[next]) visit(next, d + 1);
          S += p * memoS[next];
          C += p * memoC[next];
          L += p * memoL[next];
        }
      }
    }
    seen[state] = 1;
    memoS[state] = S;
    memoC[state] = C;
    memoL[state] = L;
  };

  const evals: Eval[] = [];
  for (let i = 0; i < k; i++) {
    if (apply(0, i)) {
      evals.push({ S: rS, C: rC, L: rL });
      continue;
    }
    const next = 1 << i;
    if (!seen[next]) visit(next, 1);
    evals.push({ S: memoS[next], C: memoC[next], L: memoL[next] });
  }
  return { evals, states };
}

// ---------------------------------------------------------------------------
// Rollouts
// ---------------------------------------------------------------------------

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How much the holder's rollout policy minds feeding the others (per opponent line progress). */
const ROLLOUT_FEED_WEIGHT = 0.5;

class Roller {
  readonly lo: Int32Array;
  readonly hi: Int32Array;
  readonly dones: Int8Array;
  readonly avail: Int8Array;
  n = 0;
  private readonly cells: Int8Array;
  private readonly dist: Float64Array;
  private readonly scratch: Float64Array;
  private readonly marks: Int8Array;
  private readonly oppMarks: Int8Array[];
  /** Some seat besides the holder is a teammate. */
  private readonly mates: boolean;

  constructor(private readonly pos: Position, private readonly feedWeight: number = ROLLOUT_FEED_WEIGHT) {
    this.lo = new Int32Array(pos.P);
    this.hi = new Int32Array(pos.P);
    this.dones = new Int8Array(pos.P);
    this.avail = new Int8Array(pos.k);
    this.cells = new Int8Array(pos.k);
    this.dist = new Float64Array(pos.k);
    this.scratch = new Float64Array(pos.k);
    this.marks = new Int8Array(pos.g.nl);
    this.oppMarks = Array.from({ length: pos.P }, () => new Int8Array(pos.g.nl));
    this.mates = pos.ally.some((a, s) => s > 0 && a === 1);
  }

  reset(): void {
    this.lo.set(this.pos.lo0);
    this.hi.set(this.pos.hi0);
    this.dones.set(this.pos.done0);
    this.n = this.pos.k;
    for (let i = 0; i < this.pos.k; i++) this.avail[i] = i;
  }

  /** Calls avail[j]; returns 0 (go on), or the outcome code: 1 solo, 2 co, 3 loss. */
  call(j: number): number {
    const { g, P, k, cellOf, ally } = this.pos;
    const i = this.avail[j];
    // Keep `avail` ascending (the low-number model reads ranks): shift instead of swap.
    this.n--;
    for (let q = j; q < this.n; q++) this.avail[q] = this.avail[q + 1];
    let h = false;
    let o = false;
    for (let s = 0; s < P; s++) {
      const cell = cellOf[s * k + i];
      const nd = this.dones[s] + gainAt(g, this.lo[s], this.hi[s], cell);
      if (cell < LO_BITS) this.lo[s] |= 1 << cell;
      else this.hi[s] |= 1 << (cell - LO_BITS);
      this.dones[s] = nd;
      if (nd >= g.toWin) {
        if (ally[s]) h = true;
        else o = true;
      }
    }
    return h ? (o ? 2 : 1) : o ? 3 : 0;
  }

  /** Index into avail of seat s's sampled call. */
  sample(s: number, rng: () => number): number {
    const { g, k, cellOf, weights } = this.pos;
    const n = this.n;
    for (let j = 0; j < n; j++) this.cells[j] = cellOf[s * k + this.avail[j]];
    const done = fillMarks(g, this.lo[s], this.hi[s], this.marks);
    modelDist(g, weights[s], this.cells, n, this.marks, done, this.dist, this.scratch);
    let u = rng();
    for (let j = 0; j < n; j++) {
      u -= this.dist[j];
      if (u < 0) return j;
    }
    return n - 1;
  }

  /**
   * The holder's all-seeing rollout policy: index into avail. Greedy on the
   * holder's board (in a teams game, on whichever team board the number
   * helps most), minus how much it feeds the other side.
   */
  holderPick(rng: () => number): number {
    const { g, P, k, cellOf, ally } = this.pos;
    const n = this.n;
    const hDone = fillMarks(g, this.lo[0], this.hi[0], this.marks);
    for (let s = 1; s < P; s++) fillMarks(g, this.lo[s], this.hi[s], this.oppMarks[s]);
    let best = -Infinity;
    let pick = 0;
    let ties = 0;
    for (let j = 0; j < n; j++) {
      const i = this.avail[j];
      const hc = cellOf[i];
      let score = greedyScore(g, this.marks, hDone, hc);
      if (this.mates) {
        for (let s = 1; s < P; s++) {
          if (!ally[s]) continue;
          const m = greedyScore(g, this.oppMarks[s], this.dones[s], cellOf[s * k + i]);
          if (m > score) score = m;
        }
      }
      const holderWins = score >= 1e6;
      let feed = 0;
      let hands = false;
      for (let s = 1; s < P; s++) {
        if (ally[s]) continue;
        const c = cellOf[s * k + i];
        const v = greedyScore(g, this.oppMarks[s], this.dones[s], c);
        if (v >= 1e6) hands = true;
        else if (v > feed) feed = v;
      }
      if (holderWins) score += hands ? 0 : 1e7;
      else if (hands) score = -1e9 + score;
      else score -= this.feedWeight * feed;
      if (score > best + 1e-9) {
        best = score;
        pick = j;
        ties = 1;
      } else if (score > best - 1e-9 && rng() * ++ties < 1) pick = j;
    }
    return pick;
  }

  /** Plays on after the holder's first call (already made); returns the outcome code. */
  playOut(rng: () => number): number {
    const P = this.pos.P;
    for (let turn = 1; this.n > 0; turn++) {
      const s = turn % P;
      const j = s === 0 ? this.holderPick(rng) : this.sample(s, rng);
      const r = this.call(j);
      if (r) return r;
    }
    return 0;
  }
}

interface Arm {
  i: number;
  n: number;
  S: number;
  C: number;
  L: number;
  /** Decided by the first call alone. */
  fixed: boolean;
}

function searchRollouts(pos: Position, candidates: number[], budgetMs: number, maxRollouts: number, now: () => number, seed: number, feed?: number, byRisk = false): { evals: Map<number, Eval & { n: number }>; rollouts: number } {
  const started = now();
  const rng = mulberry(seed);
  const roller = new Roller(pos, feed);
  const arms: Arm[] = candidates.map((i) => ({ i, n: 0, S: 0, C: 0, L: 0, fixed: false }));
  let total = 0;
  const runArm = (arm: Arm, times: number) => {
    for (let t = 0; t < times; t++) {
      roller.reset();
      const j = roller.avail.indexOf(arm.i);
      let r = roller.call(j);
      if (r && arm.n === 0) arm.fixed = true;
      if (!r) r = roller.playOut(rng);
      arm.n++;
      if (r === 1) arm.S++;
      else if (r === 2) {
        arm.C++;
        arm.L++;
      } else if (r === 3) arm.L++;
      total++;
      if (arm.fixed) return;
    }
  };
  // Successive halving keeps the best arms: by value, or (staging) by the least risk.
  const mean = (a: Arm) => (byRisk ? -a.L * 4 + a.S + CO_WIN_VALUE * a.C : a.S + CO_WIN_VALUE * a.C) / Math.max(1, a.n);
  let alive = arms.slice();
  let per = Math.max(8, Math.floor(maxRollouts / Math.max(1, arms.length) / 4));
  const outOfTime = () => now() - started > budgetMs;
  while (alive.length > 0 && total < maxRollouts && !outOfTime()) {
    for (const arm of alive) {
      if (arm.fixed) continue;
      const left = maxRollouts - total;
      if (left <= 0 || outOfTime()) break;
      runArm(arm, Math.min(per, left));
    }
    if (alive.length <= 2) {
      per *= 2;
      continue;
    }
    alive.sort((a, b) => mean(b) - mean(a));
    alive = alive.slice(0, Math.ceil(alive.length / 2));
    per *= 2;
  }
  const evals = new Map<number, Eval & { n: number }>();
  for (const a of arms) if (a.n > 0) evals.set(a.i, { S: a.S / a.n, C: a.C / a.n, L: a.L / a.n, n: a.n });
  return { evals, rollouts: total };
}

// ---------------------------------------------------------------------------
// Swaps
// ---------------------------------------------------------------------------

const lowestCell = (lo: number, hi: number) => (lo !== 0 ? 31 - Math.clz32(lo & -lo) : LO_BITS + 31 - Math.clz32(hi & -hi));

/**
 * Fewest swaps of the holder's own cells that make the winning lines out of
 * the marked set (lo, hi) (`have` cells): a swap moves one mark, so it is the
 * fewest cells of a winning-line union (of at most `have` cells) not yet
 * marked. Returns the swap to make first and how many it takes, or null when
 * none fits within `max`.
 */
function swapPlanFor(g: Geo, lo: number, hi: number, have: number, max: number, keepCell: number = -1): { a: number; b: number; left: number } | null {
  let bestCost = max + 1;
  let bestLo = 0;
  let bestHi = 0;
  const { comboLo, comboHi } = g;
  for (let c = 0; c < comboLo.length; c++) {
    const uLo = comboLo[c];
    const uHi = comboHi[c];
    if (popcount(uLo) + popcount(uHi) > have) continue;
    const cost = popcount(uLo & ~lo) + popcount(uHi & ~hi);
    if (cost < bestCost) {
      bestCost = cost;
      bestLo = uLo;
      bestHi = uHi;
      if (cost === 0) break;
    }
  }
  if (bestCost > max || bestCost === 0) return null;
  const spareLo = lo & ~bestLo;
  const spareHi = hi & ~bestHi;
  const spare = (c: number) => (c < LO_BITS ? spareLo & (1 << c) : spareHi & (1 << (c - LO_BITS))) !== 0;
  // Move a marked cell outside the union into the union; the number to be called last moves only if it must.
  let source = -1;
  for (let c = 0; c < g.cells; c++) if (spare(c) && c !== keepCell) {
    source = c;
    break;
  }
  if (source < 0) for (let c = 0; c < g.cells; c++) if (spare(c)) {
    source = c;
    break;
  }
  const a = lowestCell(bestLo & ~lo, bestHi & ~hi);
  return source < 0 ? null : { a, b: source, left: bestCost };
}

// ---------------------------------------------------------------------------
// The suggestion
// ---------------------------------------------------------------------------

const EMPTY: SearchResult = { best: null, avoid: [], winChance: null, swap: null, gain: null, method: 'none', work: 0 };

/** Instant answers only (wins, swap plans, staging steps off the turn), or null when a search is needed. Cheap enough for any thread. */
export function decisive(input: SearchInput, opts: SearchOptions = {}): SearchResult | null {
  const holderIndex = input.seats.findIndex((s) => s.userId === input.holderId);
  if (holderIndex < 0) return { ...EMPTY };
  const pos = buildPosition(input, holderIndex, opts.plainHumanPrior);
  if (!pos || pos.k === 0) return { ...EMPTY };
  return decisiveAt(pos, input, opts);
}

/** What calling rem[i] now does: [the holder (or a teammate) finishes, a rival finishes, lines it completes for the holder]. */
function firstCall(pos: Position, i: number): [boolean, boolean, number] {
  const { g, P, k, cellOf, lo0, hi0, done0, ally } = pos;
  const gain = gainAt(g, lo0[0], hi0[0], cellOf[i]);
  let mine = done0[0] + gain >= g.toWin;
  let other = false;
  for (let s = 1; s < P; s++) {
    if (done0[s] + gainAt(g, lo0[s], hi0[s], cellOf[s * k + i]) < g.toWin) continue;
    if (ally[s]) mine = true;
    else other = true;
  }
  return [mine, other, gain];
}

/** The most swaps a plan may take now (see SearchInput.swapMax). */
const swapMaxOf = (input: SearchInput, opts: SearchOptions) => input.swapMax ?? opts.swapPlanMax ?? SWAP_PLAN_MAX;

/** The seat (in position order: the holder is 0) whose call comes next off the turn. */
function toCallSeat(pos: Position, input: SearchInput): number {
  const n = input.seats.length;
  const h = input.seats.findIndex((s) => s.userId === input.holderId);
  const t = input.toCall === undefined ? -1 : input.seats.findIndex((s) => s.userId === input.toCall);
  if (t < 0 || t === h) return pos.P > 1 ? 1 : 0;
  return (t - h + n) % n;
}

function decisiveAt(pos: Position, input: SearchInput, opts: SearchOptions): SearchResult | null {
  const { g, k, cellOf, lo0, hi0, rem } = pos;
  const max = swapMaxOf(input, opts);
  const have = g.max - k;
  if (input.onTurn === false) {
    // Off the holder's turn: no call to suggest, only swaps that fit before the next call.
    if (!input.swaps || max < 1 || pos.done0[0] >= g.toWin) return { ...EMPTY };
    const now = swapPlanFor(g, lo0[0], hi0[0], have, max);
    // Complete now: the next call, whoever makes it, wins it for the holder (with that call's co-winners).
    if (now) return { ...EMPTY, winChance: 1, swap: { ...now, wins: true }, method: 'swap' };
    const step = input.stage ? stageStep(pos, toCallSeat(pos, input), false) : null;
    return step ? { ...EMPTY, swap: step, method: 'stage' } : { ...EMPTY };
  }
  let solo = -1;
  let soloGain = -1;
  let co = -1;
  let coGain = -1;
  const hands = new Uint8Array(k);
  const others = new Uint8Array(k);
  for (let i = 0; i < k; i++) {
    const [holderWins, other, gain] = firstCall(pos, i);
    if (other) others[i] = 1;
    if (other && !holderWins) hands[i] = 1;
    if (holderWins && !other && gain > soloGain) {
      solo = i;
      soloGain = gain;
    }
    if (holderWins && other && gain > coGain) {
      co = i;
      coGain = gain;
    }
  }
  const handing = () => [...hands.keys()].filter((i) => hands[i]).map((i) => rem[i]);
  if (solo >= 0) return { ...EMPTY, best: rem[solo], avoid: handing(), winChance: 1, method: 'win' };
  if (input.swaps && max >= 1) {
    // Every plan below wins on this turn's call, so the fewest swaps is best: v2's short plans
    // and the full rearrangement (marks onto a smallest line set, then call the hole) are the
    // same search with a bigger `max`.
    // Swaps alone.
    const now = swapPlanFor(g, lo0[0], hi0[0], have, max);
    // Swaps, then a call that wins alone: the hole's number completes no rival board.
    let viaCall: { plan: { a: number; b: number; left: number }; i: number } | null = null;
    for (let i = 0; i < k; i++) {
      if (others[i]) continue;
      const cell = cellOf[i];
      const plan = swapPlanFor(g, lo0[0] | loBit(cell), hi0[0] | hiBit(cell), have + 1, max, cell);
      if (plan && (!viaCall || plan.left < viaCall.plan.left)) viaCall = { plan, i };
    }
    if (now && (!viaCall || now.left <= viaCall.plan.left)) {
      // The call after the swaps no longer matters; a safe one is offered once the board is complete.
      return { ...EMPTY, avoid: handing(), winChance: 1, swap: { ...now, wins: true }, method: 'swap' };
    }
    if (viaCall) return { ...EMPTY, best: rem[viaCall.i], avoid: handing(), winChance: 1, swap: { ...viaCall.plan, wins: true }, method: 'swap' };
  }
  // A co-win is a sure win too (together): the holder is among the winners.
  if (co >= 0) return { ...EMPTY, best: rem[co], avoid: handing(), winChance: 1, method: 'win' };
  return null;
}

/** Off the turn, a bait swap must make the hole's number at least this much likelier to be the next call. */
const BAIT_MIN = 0.05;

/** Per rem[i], the chance `seat` calls it next, by its model. */
function nextCallDist(pos: Position, seat: number): Float64Array {
  const { g, k, cellOf, weights } = pos;
  const cells = new Int8Array(k);
  for (let i = 0; i < k; i++) cells[i] = cellOf[seat * k + i];
  const marks = new Int8Array(g.nl);
  const done = fillMarks(g, pos.lo0[seat], pos.hi0[seat], marks);
  const out = new Float64Array(k);
  modelDist(g, weights[seat], cells, k, marks, done, out, new Float64Array(k));
  return out;
}

/**
 * The swap planner's step between wins ("staging"), or null when there is
 * nothing to do. No board can win before it has `minUnion` numbers called
 * (16 on 5x5): its winning lines need that many cells. A swap moves one
 * mark, so the holder can keep every mark on one smallest line set and
 * complete the board the moment the minUnion-th number is called (on the
 * holder's turn at minUnion - 1, by calling the set's last cell: see
 * `decisiveAt`). One step:
 *  - fewer marks than that: move a mark that is off the set onto it, into
 *    the hole whose number is least likely to be called next (likely ones
 *    stay in the holes), onto the set holding the most marks already;
 *  - all marks on the set and one hole left, off the turn: "bait" it, swap
 *    into the hole the number the next caller is likeliest to call, so that
 *    call completes the board (and wins) at once;
 *  - enough marks for a win, but more swaps than fit before the next call:
 *    the first swap of the cheapest completion, so it fits over the next
 *    few gaps between calls.
 * After every call each step is usually one swap at most, well inside the
 * rate limit (SWAP_BURST). `toCall` is the next caller's seat (0: unknown).
 */
function stageStep(pos: Position, toCall: number, onTurn: boolean): SwapTip | null {
  const { g, k, cellOf } = pos;
  const lo = pos.lo0[0];
  const hi = pos.hi0[0];
  if (pos.done0[0] >= g.toWin) return null;
  const have = g.max - k;
  if (have >= g.minUnion) {
    const plan = swapPlanFor(g, lo, hi, have, Infinity);
    return plan && { ...plan, wins: false };
  }
  let target = -1;
  let inside = -1;
  for (const c of g.minCombos) {
    const m = popcount(g.comboLo[c] & lo) + popcount(g.comboHi[c] & hi);
    if (m > inside) {
      inside = m;
      target = c;
    }
  }
  const uLo = g.comboLo[target];
  const uHi = g.comboHi[target];
  const inU = (cell: number) => (cell < LO_BITS ? (uLo >>> cell) & 1 : (uHi >>> (cell - LO_BITS)) & 1) === 1;
  const dist = toCall > 0 ? nextCallDist(pos, toCall) : null;
  // Numbers left whose cell is on the set: the holes.
  const holes: number[] = [];
  for (let i = 0; i < k; i++) if (inU(cellOf[i])) holes.push(i);
  const outside = have - inside;
  if (outside > 0) {
    const source = lowestCell(lo & ~uLo, hi & ~uHi);
    let dest = holes[0];
    if (dist) for (const i of holes) if (dist[i] < dist[dest] - 1e-12) dest = i;
    return { a: cellOf[dest], b: source, left: outside, wins: false };
  }
  if (!onTurn && dist && holes.length === 1) {
    const hole = holes[0];
    let bait = hole;
    for (let i = 0; i < k; i++) if (dist[i] > dist[bait] + 1e-12) bait = i;
    if (bait !== hole && dist[bait] >= dist[hole] + BAIT_MIN) return { a: cellOf[hole], b: cellOf[bait], left: 1, wins: false };
  }
  return null;
}

/** The suggestion for a position; see the header. */
export function searchSuggestion(input: SearchInput, opts: SearchOptions = {}): SearchResult {
  const now = opts.now ?? (() => performance.now());
  const startedAt = now();
  const budget = opts.budgetMs ?? BUDGET_MS;
  const holderIndex = input.seats.findIndex((s) => s.userId === input.holderId);
  if (holderIndex < 0) return { ...EMPTY };
  const pos = buildPosition(input, holderIndex, opts.plainHumanPrior);
  if (!pos || pos.k === 0) return { ...EMPTY };
  const instant = decisiveAt(pos, input, opts);
  if (instant) return instant;
  const { g, k, rem } = pos;
  // Staging: the holder's own lines come from swaps, so calls are picked for safety.
  const staging = input.swaps === true && input.stage === true;

  let evals: (Eval & { n?: number })[] | null = null;
  let method: SearchResult['method'] = 'exact';
  let work = 0;
  if (!pos.rivals) {
    // Nobody left to race: any number is a win in the end; the greedy one is soonest.
    evals = Array.from({ length: k }, () => ({ S: 1, C: 0, L: 0 }));
  } else if (k <= (opts.dpMaxLeft ?? DP_MAX_LEFT)) {
    try {
      // On a slow machine the exact search may not fit: past EXACT_SHARE of the budget, rollouts take the rest.
      const solved = solveExact(pos, opts.dpMaxStates ?? DP_MAX_STATES, startedAt + EXACT_SHARE * budget, now);
      evals = solved.evals;
      work = solved.states;
    } catch (err) {
      if (!(err instanceof TooBig)) throw err;
    }
  }
  if (!evals) {
    method = 'rollouts';
    const candidates = safeCandidates(pos);
    const out = searchRollouts(pos, candidates, Math.max((1 - EXACT_SHARE) * budget, budget - (now() - startedAt)), opts.maxRollouts ?? MAX_ROLLOUTS, now, opts.seed ?? 1 + (g.max - k) * 7919, opts.rolloutFeed, staging);
    work = out.rollouts;
    evals = Array.from({ length: k }, (_, i) => out.evals.get(i) ?? null).map((e, i) => e ?? immediateEval(pos, i));
  }

  // Best: highest value (staging: lowest risk, then highest value); ties to the greedy score on the holder's board, then the lowest number.
  const marks = new Int8Array(g.nl);
  const hDone = fillMarks(g, pos.lo0[0], pos.hi0[0], marks);
  const tieScore = (i: number) => greedyScore(g, marks, hDone, pos.cellOf[i]);
  const rollouts = method === 'rollouts';
  // Never hand someone the win while another number exists, even when every number loses in the end.
  const handing = new Set(handingNow(pos));
  const safe = (i: number) => !handing.has(rem[i]) || handing.size === k;
  /** How much better e is than b: by value, or (staging) by risk first. */
  const better = (e: Eval, b: Eval) => {
    if (staging) {
      const dl = b.L - e.L;
      if (dl > 1e-9 || dl < -1e-9) return dl;
    }
    return value(e) - value(b);
  };
  let best = -1;
  let second = -1;
  for (let i = 0; i < k; i++) {
    const e = evals[i];
    if (!safe(i)) continue;
    if (rollouts && !(e.n && e.n > 0)) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    const b = evals[best];
    // Rollouts: compare only arms that survived to the last round (most samples).
    if (rollouts && (e.n ?? 0) < (b.n ?? 0)) continue;
    if (rollouts && (e.n ?? 0) > (b.n ?? 0)) {
      best = i;
      continue;
    }
    const dv = better(e, b);
    if (dv > 1e-9 || (dv > -1e-9 && tieScore(i) > tieScore(best))) {
      second = best;
      best = i;
    } else if (second < 0 || better(e, evals[second]) > 1e-9) second = i;
  }
  if (best < 0) best = Math.max(0, evals.findIndex((_, i) => safe(i)));

  const be = evals[best];
  const avoid: { n: number; rise: number }[] = [];
  for (let i = 0; i < k; i++) {
    if (i === best) continue;
    const e = evals[i];
    let need = AVOID_MIN_RISE;
    if (rollouts) {
      const n = e.n ?? 0;
      if (n === 0) continue;
      need += AVOID_SE_FACTOR * Math.sqrt((e.L * (1 - e.L)) / n + (be.L * (1 - be.L)) / Math.max(1, be.n ?? 1));
    }
    const rise = e.L - be.L;
    if (rise >= need || (e.L >= 1 && be.L < 1)) avoid.push({ n: rem[i], rise });
  }
  avoid.sort((a, b) => b.rise - a.rise || a.n - b.n);
  // Every number that hands someone the win on the spot stays, whatever the cap.
  const capped = avoid.filter((a, idx) => idx < AVOID_CAP || handing.has(a.n)).map((a) => a.n);
  for (const n of handing) if (!capped.includes(n) && n !== rem[best]) capped.push(n);
  const known = !rollouts && !input.swaps;
  const winChance = known ? be.S + be.C : null;
  const gain = known && second >= 0 ? Math.max(0, be.S + be.C - (evals[second].S + evals[second].C)) : null;
  const swap = staging && swapMaxOf(input, opts) >= 1 ? stageStep(pos, 0, true) : null;
  return { best: rem[best], avoid: capped, winChance, swap, gain, method, work };
}

/** Numbers that end the game on the spot with a rival winning and not the holder (nor a teammate). */
function handingNow(pos: Position): number[] {
  const out: number[] = [];
  for (let i = 0; i < pos.k; i++) {
    const [mine, other] = firstCall(pos, i);
    if (other && !mine) out.push(pos.rem[i]);
  }
  return out;
}

/** Candidates worth rolling out: everything that doesn't hand someone the win now (or everything, if all do). */
function safeCandidates(pos: Position): number[] {
  const handing = new Set(handingNow(pos));
  const all = Array.from({ length: pos.k }, (_, i) => i);
  const safe = all.filter((i) => !handing.has(pos.rem[i]));
  return safe.length > 0 ? safe : all;
}

/** A candidate left out of the rollouts: only what its first call decides. */
function immediateEval(pos: Position, i: number): Eval & { n: number } {
  const [h, o] = firstCall(pos, i);
  return { S: h && !o ? 1 : 0, C: h && o ? 1 : 0, L: o ? 1 : 0, n: 0 };
}

/** 5x5 swap plan from a one-word marked set (tests). */
function swapPlanFor5(marked: number, have: number, max: number, keepCell = -1) {
  return swapPlanFor(G5, marked, 0, have, max, keepCell);
}

/** Any size's swap plan from a two-word marked set (tests). */
function swapPlanForSize(size: BoardSize, lo: number, hi: number, have: number, max: number) {
  return swapPlanFor(geo(size), lo, hi, have, max);
}

/** Complete lines of a two-word set on a board of `size` (tests). */
function linesOfSize(size: BoardSize, lo: number, hi: number): number {
  return linesIn(lo, hi, geo(size));
}

export { geo as _geo, popcount as _popcount, swapPlanFor5 as _swapPlanFor, swapPlanForSize as _swapPlanForSize, linesOfSize as _linesOfSize };
