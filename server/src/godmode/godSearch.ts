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
 */
import { LINES_TO_WIN, NUMBERS_MAX } from '../game/board.util';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SeatModel = 'easy' | 'normal' | 'hard' | 'lethal' | 'human';

export interface SearchSeat {
  userId: string;
  layout: readonly (number | null)[];
  model: SeatModel;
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
  seed?: number;
  now?: () => number;
}

export interface SwapTip {
  /** Two of the holder's own cells (0-24) to swap. */
  a: number;
  b: number;
  /** Swaps left in the plan, this one included. */
  left: number;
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
  method: 'none' | 'win' | 'swap' | 'exact' | 'rollouts';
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

/** Bots: exact where their code is simple, fitted on their real calls where it isn't. */
export const BOT_MODELS: Readonly<Record<Exclude<SeatModel, 'human'>, ModelWeights>> = {
  easy: { greedy: 0, chase: 0, low: 0, uniform: 1 },
  normal: { greedy: 1, chase: 0, low: 0, uniform: 0 },
  hard: { greedy: 0.95, chase: 0.04, low: 0, uniform: 0.01 },
  lethal: { greedy: 0.45, chase: 0.5, low: 0, uniform: 0.05 },
};

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

const SIZE = 5;
const CELLS = SIZE * SIZE;
const NN = NUMBERS_MAX + 1;

const LINE_MASKS: Int32Array = (() => {
  const out: number[] = [];
  for (let r = 0; r < SIZE; r++) out.push(0b11111 << (r * SIZE));
  for (let c = 0; c < SIZE; c++) {
    let m = 0;
    for (let r = 0; r < SIZE; r++) m |= 1 << (r * SIZE + c);
    out.push(m);
  }
  let d1 = 0;
  let d2 = 0;
  for (let i = 0; i < SIZE; i++) {
    d1 |= 1 << (i * SIZE + i);
    d2 |= 1 << (i * SIZE + SIZE - 1 - i);
  }
  out.push(d1, d2);
  return Int32Array.from(out);
})();
const NL = LINE_MASKS.length;

/** Lines through each cell: CELL_LINES[CELL_START[c] .. CELL_START[c + 1]). */
const CELL_START = new Int8Array(CELLS + 1);
const CELL_LINES: Int8Array = (() => {
  const out: number[] = [];
  for (let c = 0; c < CELLS; c++) {
    CELL_START[c] = out.length;
    for (let l = 0; l < NL; l++) if (LINE_MASKS[l] & (1 << c)) out.push(l);
  }
  CELL_START[CELLS] = out.length;
  return Int8Array.from(out);
})();

/** Every set of 5 lines, as the cell mask of its union. */
const COMBOS: Int32Array = (() => {
  const out: number[] = [];
  const pick = (start: number, k: number, mask: number) => {
    if (k === LINES_TO_WIN) return void out.push(mask);
    for (let l = start; l < NL; l++) pick(l + 1, k + 1, mask | LINE_MASKS[l]);
  };
  pick(0, 0, 0);
  return Int32Array.from(out);
})();

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function linesIn(mask: number): number {
  let k = 0;
  for (let l = 0; l < NL; l++) if ((mask & LINE_MASKS[l]) === LINE_MASKS[l]) k++;
  return k;
}

/** Lines completed by adding `cell` to `mask` (cell not in mask). */
function gainAt(mask: number, cell: number): number {
  const m = mask | (1 << cell);
  let g = 0;
  for (let k = CELL_START[cell]; k < CELL_START[cell + 1]; k++) {
    const L = LINE_MASKS[CELL_LINES[k]];
    if ((m & L) === L) g++;
  }
  return g;
}

const SHAPE = [0, 1, 3, 9, 27, 0];

/**
 * `normal`'s score for calling the number in `cell` (see bot.strategy.ts):
 * a win, then lines, then progress on the nearest lines, then the cell's
 * line count as a hair's tie-break. `marks` = per-line marks on that board.
 */
function greedyScore(marks: Int8Array, done: number, cell: number): number {
  let gain = 0;
  let shape = 0;
  const end = CELL_START[cell + 1];
  for (let k = CELL_START[cell]; k < end; k++) {
    const m = marks[CELL_LINES[k]];
    if (m === SIZE - 1) gain++;
    else shape += SHAPE[m + 1];
  }
  return (done + gain >= LINES_TO_WIN ? 1e6 : 0) + gain * 1000 + shape + (end - CELL_START[cell]) * 0.01;
}

/** The line chaser's preference: marks of the best line through the cell after the call, +3 for a win. */
function chaseLevel(marks: Int8Array, done: number, cell: number): number {
  let best = 0;
  let gain = 0;
  for (let k = CELL_START[cell]; k < CELL_START[cell + 1]; k++) {
    const m = marks[CELL_LINES[k]] + 1;
    if (m > best) best = m;
    if (m === SIZE) gain++;
  }
  return best + (done + gain >= LINES_TO_WIN ? 3 : 0);
}

function fillMarks(mask: number, marks: Int8Array): number {
  let done = 0;
  for (let l = 0; l < NL; l++) {
    const m = popcount(mask & LINE_MASKS[l]);
    marks[l] = m;
    if (m === SIZE) done++;
  }
  return done;
}

const LOW_W = Float64Array.from({ length: NN }, (_, r) => Math.exp(-r / LOW_SPREAD));
const CHASE_W = Float64Array.from({ length: 10 }, (_, v) => Math.exp(CHASE_BETA * v));

/**
 * One seat's call distribution over `n` numbers (ascending, cells on this
 * seat's board in `cells`), into `out`. `marks`/`done` describe its board.
 */
function modelDist(w: ModelWeights, cells: ArrayLike<number>, n: number, marks: Int8Array, done: number, out: Float64Array, scratch: Float64Array): void {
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
      const s = greedyScore(marks, done, cells[i]);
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
      const e = CHASE_W[chaseLevel(marks, done, cells[i])];
      scratch[i] = e;
      z += e;
    }
    const f = w.chase / z;
    for (let i = 0; i < n; i++) out[i] += f * scratch[i];
  }
}

/**
 * The probability each pure component (greedy, chase, low, uniform) gives
 * the call of `number` on this board after `calledBefore`. For fitting.
 */
export function callComponents(layout: readonly (number | null)[], calledBefore: readonly number[], number: number): [number, number, number, number] {
  const pos = positionsOf(layout);
  const called = new Uint8Array(NN);
  let mask = 0;
  for (const x of calledBefore) {
    called[x] = 1;
    mask |= 1 << pos[x];
  }
  const cells = new Int8Array(NN);
  let n = 0;
  let idx = -1;
  for (let x = 1; x <= NUMBERS_MAX; x++) {
    if (called[x]) continue;
    if (x === number) idx = n;
    cells[n++] = pos[x];
  }
  const marks = new Int8Array(NL);
  const done = fillMarks(mask, marks);
  const p = new Float64Array(NN);
  const scratch = new Float64Array(NN);
  const out: number[] = [];
  for (const k of ['greedy', 'chase', 'low', 'uniform'] as const) {
    modelDist({ greedy: 0, chase: 0, low: 0, uniform: 0, [k]: 1 } as ModelWeights, cells, n, marks, done, p, scratch);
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
 * Posterior-mean mixture weights for one person, from their non-auto calls
 * this game, with HUMAN_MODEL as a Dirichlet prior of HUMAN_PRIOR_STRENGTH.
 */
export function fitHuman(layout: readonly (number | null)[], calls: readonly SearchCall[], userId: string, prior: ModelWeights = HUMAN_MODEL): ModelWeights {
  const pos = positionsOf(layout);
  const comps = ['greedy', 'chase', 'low', 'uniform'] as const;
  const alpha = comps.map((k) => Math.max(1e-3, prior[k] * HUMAN_PRIOR_STRENGTH));
  const logPost = HUMAN_GRID.map((g) => comps.reduce((acc, k, i) => acc + (alpha[i] - 1) * Math.log(Math.max(g[k], 0.005)), 0));
  const called = new Uint8Array(NN);
  let mask = 0;
  const marks = new Int8Array(NL);
  const cells = new Int8Array(NN);
  const nums = new Int8Array(NN);
  const p = new Float64Array(NN);
  const scratch = new Float64Array(NN);
  let seen = false;
  for (const call of calls) {
    if (called[call.number]) continue;
    if (call.byUserId === userId && !call.auto && pos[call.number] >= 0) {
      let n = 0;
      let idx = -1;
      for (let x = 1; x <= NUMBERS_MAX; x++) {
        if (called[x]) continue;
        if (x === call.number) idx = n;
        nums[n] = x;
        cells[n++] = pos[x];
      }
      const done = fillMarks(mask, marks);
      // Component probabilities of the call actually made.
      const comp = comps.map((k) => {
        modelDist({ greedy: 0, chase: 0, low: 0, uniform: 0, [k]: 1 } as ModelWeights, cells, n, marks, done, p, scratch);
        return p[idx];
      });
      for (let gi = 0; gi < HUMAN_GRID.length; gi++) {
        const g = HUMAN_GRID[gi];
        const mix = g.greedy * comp[0] + g.chase * comp[1] + g.low * comp[2] + g.uniform * comp[3];
        logPost[gi] += Math.log((1 - LIKELIHOOD_FLOOR) * mix + LIKELIHOOD_FLOOR / n);
      }
      seen = true;
    }
    called[call.number] = 1;
    if (pos[call.number] >= 0) mask |= 1 << pos[call.number];
  }
  if (!seen) return { ...prior };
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

function positionsOf(layout: readonly (number | null)[]): Int8Array {
  const pos = new Int8Array(NN).fill(-1);
  layout.forEach((n, c) => {
    if (n !== null && n >= 1 && n <= NUMBERS_MAX && c < CELLS) pos[n] = c;
  });
  return pos;
}

/** Everything the searches share, for one position. Seat 0 is the holder; the rest follow in turn order. */
interface Position {
  P: number;
  /** Numbers left, ascending. */
  rem: Int8Array;
  k: number;
  /** cellOf[s * k + i] = cell of rem[i] on seat s's board. */
  cellOf: Int8Array;
  /** Marked-cell mask per seat now. */
  mask0: Int32Array;
  done0: Int8Array;
  weights: ModelWeights[];
}

function buildPosition(input: SearchInput, holderIndex: number): Position | null {
  const n = input.seats.length;
  const order = [...input.seats.slice(holderIndex), ...input.seats.slice(0, holderIndex)];
  const called = new Uint8Array(NN);
  for (const c of input.calls) if (c.number >= 1 && c.number <= NUMBERS_MAX) called[c.number] = 1;
  const remList: number[] = [];
  for (let x = 1; x <= NUMBERS_MAX; x++) if (!called[x]) remList.push(x);
  const k = remList.length;
  const cellOf = new Int8Array(n * k);
  const mask0 = new Int32Array(n);
  const done0 = new Int8Array(n);
  const weights: ModelWeights[] = [];
  for (let s = 0; s < n; s++) {
    const pos = positionsOf(order[s].layout);
    for (let x = 1; x <= NUMBERS_MAX; x++) if (pos[x] < 0) return null; // a board with holes: no plan
    let m = 0;
    for (let x = 1; x <= NUMBERS_MAX; x++) if (called[x]) m |= 1 << pos[x];
    mask0[s] = m;
    done0[s] = linesIn(m);
    for (let i = 0; i < k; i++) cellOf[s * k + i] = pos[remList[i]];
    const model = order[s].model;
    weights.push(model === 'human' ? fitHuman(order[s].layout, input.calls, order[s].userId) : BOT_MODELS[model]);
  }
  return { P: n, rem: Int8Array.from(remList), k, cellOf, mask0, done0, weights };
}

// ---------------------------------------------------------------------------
// Outcome values
// ---------------------------------------------------------------------------

/** Per candidate: S = P(holder wins alone), C = P(holder co-wins), L = P(someone else wins, alone or with the holder). */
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
  const { P, k, cellOf, rem, weights } = pos;
  const size = 1 << k;
  const memoS = new Float32Array(size);
  const memoC = new Float32Array(size);
  const memoL = new Float32Array(size);
  const seen = new Uint8Array(size);
  const masks = new Int32Array((k + 1) * P);
  const dones = new Int8Array((k + 1) * P);
  masks.set(pos.mask0, 0);
  dones.set(pos.done0, 0);
  let states = 0;
  // Per depth scratch.
  const avail = new Int8Array((k + 1) * k);
  const cells = new Int8Array(k);
  const dist = new Float64Array(k);
  const scratch = new Float64Array(k);
  const marks = new Int8Array(NL);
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
      const m = masks[from + s];
      const nd = dones[from + s] + gainAt(m, cell);
      masks[to + s] = m | (1 << cell);
      dones[to + s] = nd;
      if (nd >= LINES_TO_WIN) {
        if (s === 0) holderWon = true;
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
      const done = fillMarks(masks[from], marks);
      for (let j = 0; j < n; j++) cells[j] = cellOf[mover * k + avail[base + j]];
      modelDist(weights[mover], cells, n, marks, done, dist, scratch);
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
  void rem;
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
  readonly masks: Int32Array;
  readonly dones: Int8Array;
  readonly avail: Int8Array;
  n = 0;
  private readonly cells: Int8Array;
  private readonly dist: Float64Array;
  private readonly scratch: Float64Array;
  private readonly marks: Int8Array;
  private readonly oppMarks: Int8Array[];

  constructor(private readonly pos: Position, private readonly feedWeight: number = ROLLOUT_FEED_WEIGHT) {
    this.masks = new Int32Array(pos.P);
    this.dones = new Int8Array(pos.P);
    this.avail = new Int8Array(pos.k);
    this.cells = new Int8Array(pos.k);
    this.dist = new Float64Array(pos.k);
    this.scratch = new Float64Array(pos.k);
    this.marks = new Int8Array(NL);
    this.oppMarks = Array.from({ length: pos.P }, () => new Int8Array(NL));
  }

  reset(): void {
    this.masks.set(this.pos.mask0);
    this.dones.set(this.pos.done0);
    this.n = this.pos.k;
    for (let i = 0; i < this.pos.k; i++) this.avail[i] = i;
  }

  /** Calls avail[j]; returns 0 (go on), or the outcome code: 1 solo, 2 co, 3 loss. */
  call(j: number): number {
    const { P, k, cellOf } = this.pos;
    const i = this.avail[j];
    // Keep `avail` ascending (the low-number model reads ranks): shift instead of swap.
    this.n--;
    for (let q = j; q < this.n; q++) this.avail[q] = this.avail[q + 1];
    let h = false;
    let o = false;
    for (let s = 0; s < P; s++) {
      const cell = cellOf[s * k + i];
      const nd = this.dones[s] + gainAt(this.masks[s], cell);
      this.masks[s] |= 1 << cell;
      this.dones[s] = nd;
      if (nd >= LINES_TO_WIN) {
        if (s === 0) h = true;
        else o = true;
      }
    }
    return h ? (o ? 2 : 1) : o ? 3 : 0;
  }

  /** Index into avail of seat s's sampled call. */
  sample(s: number, rng: () => number): number {
    const { k, cellOf, weights } = this.pos;
    const n = this.n;
    for (let j = 0; j < n; j++) this.cells[j] = cellOf[s * k + this.avail[j]];
    const done = fillMarks(this.masks[s], this.marks);
    modelDist(weights[s], this.cells, n, this.marks, done, this.dist, this.scratch);
    let u = rng();
    for (let j = 0; j < n; j++) {
      u -= this.dist[j];
      if (u < 0) return j;
    }
    return n - 1;
  }

  /** The holder's all-seeing rollout policy: index into avail. */
  holderPick(rng: () => number): number {
    const { P, k, cellOf } = this.pos;
    const n = this.n;
    const hDone = fillMarks(this.masks[0], this.marks);
    for (let s = 1; s < P; s++) fillMarks(this.masks[s], this.oppMarks[s]);
    let best = -Infinity;
    let pick = 0;
    let ties = 0;
    for (let j = 0; j < n; j++) {
      const i = this.avail[j];
      const hc = cellOf[i];
      let score = greedyScore(this.marks, hDone, hc);
      const holderWins = score >= 1e6;
      let feed = 0;
      let hands = false;
      for (let s = 1; s < P; s++) {
        const c = cellOf[s * k + i];
        const g = greedyScore(this.oppMarks[s], this.dones[s], c);
        if (g >= 1e6) hands = true;
        else if (g > feed) feed = g;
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

function searchRollouts(pos: Position, candidates: number[], budgetMs: number, maxRollouts: number, now: () => number, seed: number, feed?: number): { evals: Map<number, Eval & { n: number }>; rollouts: number } {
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
  const mean = (a: Arm) => (a.S + CO_WIN_VALUE * a.C) / Math.max(1, a.n);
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

/**
 * Fewest swaps of the holder's own cells that make 5 lines out of `marked`
 * (popcount `have`): a swap moves one mark, so it is the fewest cells of a
 * 5-line union (of at most `have` cells) not yet marked. Returns the swap to
 * make first and how many it takes, or null when none fits within `max`.
 */
function swapPlanFor(marked: number, have: number, max: number, keepCell: number = -1): { a: number; b: number; left: number } | null {
  let bestCost = max + 1;
  let bestUnion = 0;
  for (let c = 0; c < COMBOS.length; c++) {
    const U = COMBOS[c];
    if (popcount(U) > have) continue;
    const cost = popcount(U & ~marked);
    if (cost < bestCost) {
      bestCost = cost;
      bestUnion = U;
      if (cost === 0) break;
    }
  }
  if (bestCost > max || bestCost === 0) return null;
  const target = bestUnion & ~marked;
  const spare = marked & ~bestUnion;
  // Move a marked cell outside the union into the union; the number to be called last moves only if it must.
  let source = -1;
  for (let c = 0; c < CELLS; c++) if (spare & (1 << c) && c !== keepCell) {
    source = c;
    break;
  }
  if (source < 0) for (let c = 0; c < CELLS; c++) if (spare & (1 << c)) {
    source = c;
    break;
  }
  const a = 31 - Math.clz32(target & -target);
  return source < 0 ? null : { a, b: source, left: bestCost };
}

// ---------------------------------------------------------------------------
// The suggestion
// ---------------------------------------------------------------------------

const EMPTY: SearchResult = { best: null, avoid: [], winChance: null, swap: null, method: 'none', work: 0 };

/** Instant answers only (wins and swap plans), or null when a search is needed. Cheap enough for any thread. */
export function decisive(input: SearchInput, opts: SearchOptions = {}): SearchResult | null {
  const holderIndex = input.seats.findIndex((s) => s.userId === input.holderId);
  if (holderIndex < 0) return { ...EMPTY };
  const pos = buildPosition(input, holderIndex);
  if (!pos || pos.k === 0) return { ...EMPTY };
  return decisiveAt(pos, input, opts);
}

function decisiveAt(pos: Position, input: SearchInput, opts: SearchOptions): SearchResult | null {
  const { P, k, cellOf, mask0, done0, rem } = pos;
  let solo = -1;
  let soloGain = -1;
  let co = -1;
  let coGain = -1;
  const hands = new Uint8Array(k);
  for (let i = 0; i < k; i++) {
    const g = gainAt(mask0[0], cellOf[i]);
    const holderWins = done0[0] + g >= LINES_TO_WIN;
    let other = false;
    for (let s = 1; s < P; s++) if (done0[s] + gainAt(mask0[s], cellOf[s * k + i]) >= LINES_TO_WIN) other = true;
    if (other && !holderWins) hands[i] = 1;
    if (holderWins && !other && g > soloGain) {
      solo = i;
      soloGain = g;
    }
    if (holderWins && other && g > coGain) {
      co = i;
      coGain = g;
    }
  }
  const handing = () => [...hands.keys()].filter((i) => hands[i]).map((i) => rem[i]);
  if (solo >= 0) return { best: rem[solo], avoid: handing(), winChance: 1, swap: null, method: 'win', work: 0 };
  if (input.swaps) {
    const max = opts.swapPlanMax ?? SWAP_PLAN_MAX;
    const have = NUMBERS_MAX - k;
    // Swaps alone.
    const now = swapPlanFor(mask0[0], have, max);
    // Swaps, then a call that wins alone (no other board finishes on it).
    let viaCall: { plan: { a: number; b: number; left: number }; i: number } | null = null;
    for (let i = 0; i < k; i++) {
      if (hands[i]) continue;
      let other = false;
      for (let s = 1; s < P; s++) if (done0[s] + gainAt(mask0[s], cellOf[s * k + i]) >= LINES_TO_WIN) other = true;
      if (other) continue;
      const plan = swapPlanFor(mask0[0] | (1 << cellOf[i]), have + 1, max, cellOf[i]);
      if (plan && (!viaCall || plan.left < viaCall.plan.left)) viaCall = { plan, i };
    }
    if (now && (!viaCall || now.left <= viaCall.plan.left)) {
      // The call after the swaps no longer matters; still offer a safe one.
      return { best: null, avoid: handing(), winChance: 1, swap: now, method: 'swap', work: 0 };
    }
    if (viaCall) return { best: rem[viaCall.i], avoid: handing(), winChance: 1, swap: viaCall.plan, method: 'swap', work: 0 };
  }
  // A co-win is a sure win too (together): the holder is among the winners.
  if (co >= 0) return { best: rem[co], avoid: handing(), winChance: 1, swap: null, method: 'win', work: 0 };
  return null;
}

/** The suggestion for a position; see the header. */
export function searchSuggestion(input: SearchInput, opts: SearchOptions = {}): SearchResult {
  const now = opts.now ?? (() => performance.now());
  const startedAt = now();
  const budget = opts.budgetMs ?? BUDGET_MS;
  const holderIndex = input.seats.findIndex((s) => s.userId === input.holderId);
  if (holderIndex < 0) return { ...EMPTY };
  const pos = buildPosition(input, holderIndex);
  if (!pos || pos.k === 0) return { ...EMPTY };
  const instant = decisiveAt(pos, input, opts);
  if (instant) return instant;
  const { k, rem } = pos;

  let evals: (Eval & { n?: number })[] | null = null;
  let method: SearchResult['method'] = 'exact';
  let work = 0;
  if (pos.P === 1) {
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
    const out = searchRollouts(pos, candidates, Math.max((1 - EXACT_SHARE) * budget, budget - (now() - startedAt)), opts.maxRollouts ?? MAX_ROLLOUTS, now, opts.seed ?? 1 + (NUMBERS_MAX - k) * 7919, opts.rolloutFeed);
    work = out.rollouts;
    evals = Array.from({ length: k }, (_, i) => out.evals.get(i) ?? null).map((e, i) => e ?? immediateEval(pos, i));
  }

  // Best: highest value; ties to the greedy score on the holder's board, then the lowest number.
  const marks = new Int8Array(NL);
  const hDone = fillMarks(pos.mask0[0], marks);
  const tieScore = (i: number) => greedyScore(marks, hDone, pos.cellOf[i]);
  const rollouts = method === 'rollouts';
  // Never hand someone the win while another number exists, even when every number loses in the end.
  const handing = new Set(handingNow(pos));
  const safe = (i: number) => !handing.has(rem[i]) || handing.size === k;
  let best = -1;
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
    const dv = value(e) - value(b);
    if (dv > 1e-9 || (dv > -1e-9 && tieScore(i) > tieScore(best))) best = i;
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
  return { best: rem[best], avoid: capped, winChance: rollouts || input.swaps ? null : be.S + be.C, swap: null, method, work };
}

/** Numbers that end the game on the spot with someone else winning and not the holder. */
function handingNow(pos: Position): number[] {
  const { P, k, cellOf, mask0, done0, rem } = pos;
  const out: number[] = [];
  for (let i = 0; i < k; i++) {
    if (done0[0] + gainAt(mask0[0], cellOf[i]) >= LINES_TO_WIN) continue;
    for (let s = 1; s < P; s++)
      if (done0[s] + gainAt(mask0[s], cellOf[s * k + i]) >= LINES_TO_WIN) {
        out.push(rem[i]);
        break;
      }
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
  const { P, k, cellOf, mask0, done0 } = pos;
  const h = done0[0] + gainAt(mask0[0], cellOf[i]) >= LINES_TO_WIN;
  let o = false;
  for (let s = 1; s < P; s++) if (done0[s] + gainAt(mask0[s], cellOf[s * k + i]) >= LINES_TO_WIN) o = true;
  return { S: h && !o ? 1 : 0, C: h && o ? 1 : 0, L: o ? 1 : 0, n: 0 };
}

export { popcount as _popcount, swapPlanFor as _swapPlanFor };
