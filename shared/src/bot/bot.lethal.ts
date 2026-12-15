/**
 * The `lethal` bot level: the strongest fair caller we could build. Pure
 * functions, no engine imports, no I/O, randomness only through the
 * injected `Rng`. It reads exactly the `BotView` the other levels get: its
 * own board, the called numbers, the call log and public line counts
 * (none in a Blind game: then only what any player knows, that nobody has
 * won yet).
 *
 * Why it looks like this (measured with `npm run bot:bench` and offline
 * experiments, not just theory):
 *
 * 1. The race splits in two. An opponent's board is a random arrangement as
 *    far as we can tell, and every uncalled number has the same public
 *    history, so from our side every opponent call is a draw from the
 *    uncalled numbers, and from theirs every call of ours is too. Their
 *    finish time therefore does not depend on which number we call; ours
 *    does. So: estimate when each opponent is likely to finish, then play
 *    our own board to maximise P(we finish first), a co-win counting half.
 *    (`hard` instead maximises lines right now.)
 *
 * 2. Late game, that is solved exactly. With at most `DP_MAX_LEFT` numbers
 *    left, a dynamic programme over every subset of our unmarked cells
 *    (2^15 states, a few ms) gives the optimal call against the estimated
 *    finish-time curve. Opponent turns are chance nodes weighted by a
 *    per-opponent calling model (point 5). Offline, the same programme over
 *    all 2^25 boards, used as an oracle, wins about 54.6% against `hard` head
 *    to head: the game is mostly luck, and that is roughly the ceiling for a
 *    fair bot.
 *
 * 3. Early game, a soft-min over the 792 five-line combinations: each
 *    unmarked cell scores the sum, over the combinations through it, of
 *    w^(cells the combination still misses). It steers towards cells shared
 *    by many nearly complete 5-line sets, which greedy line counting does
 *    not see. With the exact endgame on top it plays as well as the oracle
 *    early on; greedy openings cost about 3 points.
 *
 * 4. Opponent finish times come from sampled boards. For each opponent we
 *    sample boards consistent with their calls: their own calls are placed
 *    where a greedy caller would have put them (exactly the posterior for a
 *    greedy caller that breaks ties at random), other calls anywhere, and
 *    samples that disagree with their public line count are retried. Each
 *    sample then plays on to see when it finishes. This makes the bot
 *    sharper when an opponent is close to winning.
 *
 * 5. Humans are label-biased: many reach for low numbers. Per opponent we
 *    fit, from this game's call log, a mixture "with probability m, the k-th
 *    lowest uncalled number with weight e^(-lambda k); otherwise a call that
 *    has nothing to do with the labels" (a small Bayesian grid with half the
 *    prior on "unbiased"). The endgame programme then expects them to call
 *    low numbers for us, the opening avoids spending our calls on numbers
 *    they are about to call anyway, and their sampled boards progress more
 *    slowly. Against unbiased callers the fit stays near m = 0.
 *
 * 6. `hard`'s patterned-board danger model is kept: the caller passes in the
 *    posterior that an opponent typed a 1..25-style board; those boards are
 *    sampled for their finish times, and candidates that would complete
 *    lines on them are penalised.
 *
 * 7. Point 1 assumes opponent boards are random arrangements. The other
 *    bot levels' boards are not: they all put 1-16 on their five lines, so
 *    two of them mostly co-win on call 16. Against exactly one such bot
 *    lethal arranges its board differently (`layoutStyleFor` in
 *    bot.strategy.ts), and point 5 then notices the bot calls low numbers,
 *    so lethal leaves those to it and calls its own late numbers, which do
 *    nothing for the bot's board. Against two or more of them nothing we
 *    tried helped (not even sampling their boards from the true layout
 *    distribution); see docs/bot-poc.md.
 *
 * Board sizes. Everything above is written for 5x5 (25 cells, 12 lines, 5
 * to win) and runs unchanged on a 6x6 board (36 cells, 14 lines, 6 to win,
 * 3003 six-line combinations): the size comes from the bot's own board.
 * 36 cells don't fit a 32-bit mask, so a cell set is two words: cells 0-29
 * in `lo`, 30-35 in `hi` (30 bits each, so no sign bit is ever set and
 * `(a & b) === b` holds as written). A 5x5 board only ever uses `lo`. The
 * endgame programme needs neither: its states are subsets of the numbers
 * left (at most DP_MAX_LEFT bits), and each line is the subset of those
 * it still needs.
 *
 * Teams. In a teams game the team wins when any of its boards finishes, and
 * the seat sees its teammates' boards (`yourTeammates`, like a person in the
 * seat). So the teammates leave the race: they are not sampled and not
 * feared (nor are their patterned boards), and their boards join ours. A
 * number that finishes a teammate's board wins at once; the opening sums the
 * soft-min over every team board (a board nearer to finishing weighs more
 * by itself); the endgame programme ends a line of play as soon as any team
 * board holds the winning lines (each teammate line is again the subset of
 * the numbers left it needs). Teammates' own calls are still chance nodes
 * by their label model. In a Blind game nothing changes here: teammates'
 * counts are visible anyway, and opponents' are handled as above.
 */
import { GRID_SIZE, boardLines, boardSizeOfCells, boardSpec } from '../game/board.util';
import type { BoardSize } from '../types';
import { Rng } from './bot.rng';
import { teammateLayouts, teammatesOf } from './bot.strategy';
import type { BotView } from './bot.strategy';

/** Cells 0..LO_BITS-1 go in a set's `lo` word, the rest (6x6 only) in `hi`. */
const LO_BITS = 30;

/** One board size's lines and line combinations, as two-word cell masks. Built once per size. */
interface Geo {
  size: number;
  cells: number;
  /** The highest number (25 or 36). */
  max: number;
  /** max + 1: arrays indexed by number. */
  nn: number;
  linesToWin: number;
  /** How many lines (12 or 14). */
  nl: number;
  /** Cells of each line. */
  lineCells: readonly (readonly number[])[];
  lineLo: Int32Array;
  lineHi: Int32Array;
  /** Lines through each cell, flattened: cellLineIds[cellLineStart[c] .. cellLineStart[c + 1]). */
  cellLineStart: Int8Array;
  cellLineIds: Int8Array;
  /** Every combination of linesToWin lines (792 on 5x5, 3003 on 6x6), as the cell mask of its union. */
  comboLo: Int32Array;
  comboHi: Int32Array;
  /** The combinations through each cell. */
  cellCombos: readonly Uint16Array[];
  /** SOFT_W^k for k = 0..cells. */
  pw: Float64Array;
}

function loBit(cell: number): number {
  return cell < LO_BITS ? 1 << cell : 0;
}

function hiBit(cell: number): number {
  return cell < LO_BITS ? 0 : 1 << (cell - LO_BITS);
}

const GEOS = new Map<BoardSize, Geo>();

function geo(size: BoardSize): Geo {
  let g = GEOS.get(size);
  if (g) return g;
  const spec = boardSpec(size);
  const cells = spec.cells;
  const lineCells = boardLines(size);
  const lineLo = Int32Array.from(lineCells.map((line) => line.reduce((m, c) => m | loBit(c), 0)));
  const lineHi = Int32Array.from(lineCells.map((line) => line.reduce((m, c) => m | hiBit(c), 0)));
  const nl = lineCells.length;
  const starts = [0];
  const ids: number[] = [];
  for (let c = 0; c < cells; c++) {
    lineCells.forEach((line, i) => (line.includes(c) ? ids.push(i) : 0));
    starts.push(ids.length);
  }
  const comboLo: number[] = [];
  const comboHi: number[] = [];
  const pick = (start: number, k: number, lo: number, hi: number) => {
    if (k === spec.linesToWin) {
      comboLo.push(lo);
      comboHi.push(hi);
      return;
    }
    for (let l = start; l < nl; l++) pick(l + 1, k + 1, lo | lineLo[l], hi | lineHi[l]);
  };
  pick(0, 0, 0, 0);
  const cellCombos = Array.from({ length: cells }, (_, c) => {
    const out: number[] = [];
    for (let i = 0; i < comboLo.length; i++) if (comboLo[i] & loBit(c) || comboHi[i] & hiBit(c)) out.push(i);
    return Uint16Array.from(out);
  });
  const pw = new Float64Array(cells + 1);
  for (let k = 0; k <= cells; k++) pw[k] = Math.pow(SOFT_W, k);
  g = {
    size,
    cells,
    max: spec.max,
    nn: spec.max + 1,
    linesToWin: spec.linesToWin,
    nl,
    lineCells,
    lineLo,
    lineHi,
    cellLineStart: Int8Array.from(starts),
    cellLineIds: Int8Array.from(ids),
    comboLo: Int32Array.from(comboLo),
    comboHi: Int32Array.from(comboHi),
    cellCombos,
    pw,
  };
  GEOS.set(size, g);
  return g;
}

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Complete lines in the cell set (lo, hi). */
function linesIn(g: Geo, lo: number, hi: number): number {
  let k = 0;
  for (let i = 0; i < g.nl; i++) if ((lo & g.lineLo[i]) === g.lineLo[i] && (hi & g.lineHi[i]) === g.lineHi[i]) k++;
  return k;
}

// ---------------------------------------------------------------------------
// Tunables (chosen with the benchmark; see the header)
// ---------------------------------------------------------------------------

/** Exact endgame once this many numbers (or fewer) are left: 2^15 states. */
export const DP_MAX_LEFT = 15;
/** Soft-min base for the opening heuristic. */
const SOFT_W = 0.1;
/** Sampled boards per opponent for their finish-time curve (fewer each at bigger tables). */
const OPP_SAMPLES_TOTAL = 240;
const OPP_SAMPLES_MIN = 48;
/** Samples always taken before the time budget is looked at. */
const OPP_SAMPLES_FLOOR = 8;
/** Retries per sampled board to match the opponent's public line count. */
const SAMPLE_RETRIES = 4;
/** Endgame penalty, in win probability, per line handed to an opponent who may have typed a patterned board. */
const PATTERN_LINE_PENALTY = 0.02;
/** Opening: fraction of a candidate's score lost per line it hands such an opponent. */
const PATTERN_LINE_DISCOUNT = 0.25;

export const LETHAL_BUDGET_MS = 20;

export interface LethalOptions {
  /** Wall-clock budget in ms for sampling opponents' boards (the endgame programme itself is a fixed few ms). */
  budgetMs?: number;
  /** Cap on sampled boards per opponent (the iteration cap). */
  maxSamples?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

/** `hard`'s posterior that an opponent typed one of a few patterned boards. */
export interface PatternHints {
  /** Each patterned board, as the number in each cell. */
  readonly boards: readonly (readonly number[])[];
  /** Per opponent userId, the posterior weight of each board (the rest is "random board"). */
  readonly beliefs: ReadonlyMap<string, readonly number[]>;
}

// ---------------------------------------------------------------------------
// Label-bias model
// ---------------------------------------------------------------------------

/** Grid of (m, lambda): with probability m, the k-th lowest uncalled number with weight e^(-lambda k). */
const LABEL_GRID: readonly { m: number; lambda: number; prior: number }[] = (() => {
  const grid = [{ m: 0, lambda: 1, prior: 0.5 }];
  const ms = [0.3, 0.6, 0.9];
  const lambdas = [0.5, 1, 2];
  for (const m of ms) for (const lambda of lambdas) grid.push({ m, lambda, prior: 0.5 / (ms.length * lambdas.length) });
  return grid;
})();

/** P(the rank-r lowest of `left` numbers) under a geometric with rate lambda, truncated to `left`. */
function rankProb(lambda: number, r: number, left: number): number {
  const q = Math.exp(-lambda);
  return (Math.pow(q, r) * (1 - q)) / (1 - Math.pow(q, left));
}

/** A rank drawn from that truncated geometric (0 = lowest uncalled). */
function sampleRank(lambda: number, left: number, rng: Rng): number {
  const q = Math.exp(-lambda);
  const u = rng() * (1 - Math.pow(q, left));
  return Math.min(left - 1, Math.floor(Math.log(1 - u) / Math.log(q)));
}

interface LabelModel {
  /** Posterior weight per grid entry. */
  post: Float64Array;
  /** Predictive P(they call the rank-r lowest | `left` numbers left), at index left * nn + r. */
  table: Float64Array;
}

function fitLabelModel(geo: Geo, view: BotView, userId: string): LabelModel {
  const NN = geo.nn;
  const logPost = LABEL_GRID.map((g) => Math.log(g.prior));
  const called = new Uint8Array(NN);
  for (const call of view.calls) {
    if (called[call.number]) continue;
    if (call.byUserId === userId && !call.auto) {
      let left = 0;
      let rank = 0;
      for (let n = 1; n <= geo.max; n++) {
        if (called[n]) continue;
        if (n < call.number) rank++;
        left++;
      }
      LABEL_GRID.forEach((g, i) => (logPost[i] += Math.log(g.m * rankProb(g.lambda, rank, left) + (1 - g.m) / left)));
    }
    called[call.number] = 1;
  }
  const max = Math.max(...logPost);
  const post = Float64Array.from(logPost.map((v) => Math.exp(v - max)));
  const total = post.reduce((a, b) => a + b, 0);
  for (let i = 0; i < post.length; i++) post[i] /= total;
  const table = new Float64Array(NN * NN);
  for (let left = 1; left <= geo.max; left++) {
    for (let r = 0; r < left; r++) {
      let p = 0;
      LABEL_GRID.forEach((g, i) => (p += post[i] * (g.m * rankProb(g.lambda, r, left) + (1 - g.m) / left)));
      table[left * NN + r] = p;
    }
  }
  return { post, table };
}

function sampleIndex(weights: ArrayLike<number>, total: number, rng: Rng): number {
  let u = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    u -= weights[i];
    if (u < 0) return i;
  }
  return weights.length - 1;
}

// ---------------------------------------------------------------------------
// Greedy caller, the model of an opponent's board-driven calls
// ---------------------------------------------------------------------------

/** Index m + 1 for a line at m marks; 5 only comes up on a 6x6 board. */
const SHAPE_WEIGHT = [0, 1, 3, 9, 27, 81];

/** `normal`'s score for calling the number in `cell`, from per-line marks. */
function greedyScore(g: Geo, marks: Int8Array, done: number, cell: number): number {
  let gain = 0;
  let shape = 0;
  const end = g.cellLineStart[cell + 1];
  for (let k = g.cellLineStart[cell]; k < end; k++) {
    const m = marks[g.cellLineIds[k]];
    if (m === g.size - 1) gain++;
    else shape += SHAPE_WEIGHT[m + 1];
  }
  return (done + gain >= g.linesToWin ? 1e6 : 0) + gain * 1000 + shape + (end - g.cellLineStart[cell]) * 0.01;
}

/** Index into `cells[0..n)` of the greedy pick, ties broken at random. */
function greedyIndex(g: Geo, cells: ArrayLike<number>, n: number, marks: Int8Array, done: number, rng: Rng): number {
  let best = -Infinity;
  let ties = 0;
  let pick = 0;
  for (let i = 0; i < n; i++) {
    const s = greedyScore(g, marks, done, cells[i]);
    if (s > best + 1e-9) {
      best = s;
      ties = 1;
      pick = i;
    } else if (s > best - 1e-9 && rng() * ++ties < 1) pick = i;
  }
  return pick;
}

function markCell(g: Geo, marks: Int8Array, done: number, cell: number): number {
  const end = g.cellLineStart[cell + 1];
  for (let k = g.cellLineStart[cell]; k < end; k++) if (++marks[g.cellLineIds[k]] === g.size) done++;
  return done;
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

interface Seat {
  userId: string;
  /** On our team (a teams game): not a rival, its board (if we see it) is one of ours. */
  mate: boolean;
  /** Their public line count; null in a Blind game, where the sampled boards can't be checked against it. */
  linesCompleted: number | null;
  label: LabelModel;
  /** Posterior weight per patterned board, if any. */
  patterns: readonly number[] | undefined;
}

interface Game {
  g: Geo;
  view: BotView;
  seats: readonly Seat[];
  /** rot[i] = seat making call c0 + 1 + i (mod P): 1-based into `seats`, 0 = us. */
  rot: readonly number[];
  /** Calls made so far: our call now is call number c0 + 1. */
  c0: number;
  /** Uncalled numbers, ascending. */
  remaining: readonly number[];
  patternPos: readonly Int8Array[];
  /** Our teammates' boards we can see, as number -> cell (a teams game; empty otherwise). */
  matePos: readonly Int8Array[];
}

/**
 * Lethal's call. Always a legal (uncalled) number while one is left; throws
 * only when none is. Deterministic for a given `rng` unless the time budget
 * cuts the sampling short (tests pin the clock).
 */
export function chooseLethalCall(view: BotView, selfId: string, rng: Rng, opts: LethalOptions = {}, patterns?: PatternHints): number {
  const now = opts.now ?? (() => performance.now());
  const started = now();
  const budgetMs = opts.budgetMs ?? LETHAL_BUDGET_MS;

  // The board size is the bot's own board's: 25 cells for 5x5, 36 for 6x6.
  const g = geo(boardSizeOfCells(view.yourLayout.length) ?? GRID_SIZE);
  const NN = g.nn;
  const called = new Uint8Array(NN);
  for (const n of view.calledNumbers) called[n] = 1;
  const remaining: number[] = [];
  for (let n = 1; n <= g.max; n++) if (!called[n]) remaining.push(n);
  const left = remaining.length;
  if (left === 0) throw new Error('No numbers left to call.');
  if (left === 1) return remaining[0];

  const myPos = new Int8Array(NN).fill(-1);
  view.yourLayout.forEach((n, c) => {
    if (n !== null && n >= 1 && n <= g.max) myPos[n] = c;
  });
  // A board with holes cannot be planned on; any legal number will do.
  if (remaining.some((n) => myPos[n] < 0)) return remaining[Math.floor(rng() * left)];
  let myLo = 0;
  let myHi = 0;
  for (const n of view.calledNumbers) {
    if (myPos[n] < 0) continue;
    myLo |= loBit(myPos[n]);
    myHi |= hiBit(myPos[n]);
  }
  for (const n of remaining) if (linesIn(g, myLo | loBit(myPos[n]), myHi | hiBit(myPos[n])) >= g.linesToWin) return n;

  // A teams game: our teammates' boards are ours too, and any of them finishing wins.
  const mates = new Set(teammatesOf(view, selfId));
  const matePos = (mates.size > 0 ? teammateLayouts(view, selfId) : []).map((layout) => {
    const pos = new Int8Array(NN).fill(-1);
    layout.forEach((n, c) => (pos[n] = c));
    return pos;
  });
  for (const pos of matePos) {
    let lo = 0;
    let hi = 0;
    for (const n of view.calledNumbers) {
      lo |= loBit(pos[n]);
      hi |= hiBit(pos[n]);
    }
    for (const n of remaining) if (linesIn(g, lo | loBit(pos[n]), hi | hiBit(pos[n])) >= g.linesToWin) return n;
  }

  const seats: Seat[] = view.players
    .filter((p) => p.userId !== selfId && !p.quit)
    .map((p) => {
      const mate = mates.has(p.userId);
      return { userId: p.userId, mate, linesCompleted: p.linesCompleted, label: fitLabelModel(g, view, p.userId), patterns: mate ? undefined : patterns?.beliefs.get(p.userId) };
    });
  // Calling order after us: whoever called longest ago goes next.
  const lastCall = new Map<string, number>();
  view.calls.forEach((c, i) => lastCall.set(c.byUserId, i));
  const rot = seats
    .map((s, i) => ({ seat: i + 1, last: lastCall.get(s.userId) ?? -1 }))
    .sort((a, b) => a.last - b.last)
    .map((x) => x.seat);
  rot.push(0);
  const patternPos = (patterns?.boards ?? []).map((board) => {
    const pos = new Int8Array(NN);
    board.forEach((n, c) => (pos[n] = c));
    return pos;
  });
  const game: Game = { g, view, seats, rot, c0: view.calledNumbers.length, remaining, patternPos, matePos };
  const threat = patternThreat(game);

  let values: Float64Array;
  if (left > DP_MAX_LEFT) {
    values = openingScores(game, myLo, myHi, myPos);
    for (let i = 0; i < left; i++) values[i] *= (1 - threat.win[i]) * Math.max(0, 1 - PATTERN_LINE_DISCOUNT * threat.lines[i]);
  } else {
    const finish = finishValues(game, rng, () => now() - started > budgetMs, opts.maxSamples);
    values = endgameValues(game, myPos, finish);
    for (let i = 0; i < left; i++) values[i] = values[i] * (1 - threat.win[i]) - PATTERN_LINE_PENALTY * threat.lines[i];
  }

  // Best value, ties (relative to the scale: opening scores can be ~1e-15) broken with the rng.
  let scale = 0;
  for (let i = 0; i < left; i++) scale = Math.max(scale, Math.abs(values[i]));
  const eps = scale * 1e-9;
  let best = -Infinity;
  let pick = remaining[0];
  let ties = 0;
  for (let i = 0; i < left; i++) {
    const v = values[i];
    if (v > best + eps) {
      best = v;
      pick = remaining[i];
      ties = 1;
    } else if (v >= best - eps && rng() * ++ties < 1) pick = remaining[i];
  }
  return pick;
}

/**
 * Per candidate: the probability it hands some opponent the win, and the
 * expected lines it hands them, on boards they may have typed in order.
 */
function patternThreat(game: Game): { win: Float64Array; lines: Float64Array } {
  const { g, remaining, seats, patternPos, view } = game;
  const win = new Float64Array(remaining.length);
  const lines = new Float64Array(remaining.length);
  if (!seats.some((s) => s.patterns)) return { win, lines };
  const perBoard = patternPos.map((pos) => {
    let lo = 0;
    let hi = 0;
    for (const n of view.calledNumbers) {
      lo |= loBit(pos[n]);
      hi |= hiBit(pos[n]);
    }
    const done = linesIn(g, lo, hi);
    return remaining
      .map((n) => linesIn(g, lo | loBit(pos[n]), hi | hiBit(pos[n])) - done)
      .map((gain) => ({ gain, wins: gain > 0 && done + gain >= g.linesToWin }));
  });
  for (const s of seats) {
    s.patterns?.forEach((w, b) => {
      if (w < 1e-6 || !perBoard[b]) return;
      perBoard[b].forEach((g, i) => {
        lines[i] += w * g.gain;
        if (g.wins) win[i] = 1 - (1 - win[i]) * (1 - w);
      });
    });
  }
  return { win, lines };
}

/**
 * Opening: soft-min closeness over the five-line combinations, scaled by
 * how likely it is that no opponent calls the number before our next turn
 * (relative to unbiased callers, so against those the ranking is pure
 * soft-min).
 */
function openingScores(game: Game, myLo: number, myHi: number, myPos: Int8Array): Float64Array {
  const { g, remaining, seats, matePos, view } = game;
  const { pw, comboLo, comboHi } = g;
  const comboValue = new Float64Array(comboLo.length);
  for (let i = 0; i < comboValue.length; i++) comboValue[i] = pw[popcount(comboLo[i] & ~myLo) + popcount(comboHi[i] & ~myHi)];
  // Teams: the same closeness on each teammate's board, added in.
  const mateValues = matePos.map((pos) => {
    let lo = 0;
    let hi = 0;
    for (const n of view.calledNumbers) {
      lo |= loBit(pos[n]);
      hi |= hiBit(pos[n]);
    }
    const v = new Float64Array(comboLo.length);
    for (let i = 0; i < v.length; i++) v[i] = pw[popcount(comboLo[i] & ~lo) + popcount(comboHi[i] & ~hi)];
    return v;
  });
  const left = remaining.length;
  const out = new Float64Array(left);
  const uniformKeep = Math.pow(1 - 1 / left, seats.length);
  for (let i = 0; i < left; i++) {
    let s = 0;
    for (const id of g.cellCombos[myPos[remaining[i]]]) s += comboValue[id];
    mateValues.forEach((v, m) => {
      for (const id of g.cellCombos[matePos[m][remaining[i]]]) s += v[id];
    });
    let keep = 1;
    for (const seat of seats) keep *= 1 - seat.label.table[left * g.nn + i];
    out[i] = (s * keep) / uniformKeep;
  }
  return out;
}

/**
 * V[t] = value of us completing the winning lines (5, or 6 on 6x6) after
 * exactly t calls: the chance that every opponent is still short of them by
 * then, plus half the chance that someone completes on that same call (a
 * co-win).
 */
function finishValues(game: Game, rng: Rng, outOfTime: () => boolean, maxSamples: number | undefined): Float64Array {
  const { g, view, seats, rot, c0, remaining, patternPos } = game;
  const { cells: CELLS, nn: NN, nl: NL } = g;
  const H = g.max + 2;
  const V = new Float64Array(H);
  // Teammates are no rivals: only the other team's finish times count.
  const rivals = seats.filter((s) => !s.mate).length;
  if (rivals === 0) {
    // Nobody left to race: sooner is simply better.
    for (let t = 0; t < H; t++) V[t] = 1 - t / H;
    return V;
  }
  const P = seats.length + 1;
  const perSeat = Math.max(1, Math.min(maxSamples ?? Infinity, Math.max(OPP_SAMPLES_MIN, Math.floor(OPP_SAMPLES_TOTAL / rivals))));
  const survive = new Float64Array(H).fill(1);
  const surviveOrTie = new Float64Array(H).fill(1);
  const pos = new Int8Array(NN);
  const marks = new Int8Array(NL);
  const startMarks = new Int8Array(NL);
  const taken = new Uint8Array(CELLS);
  const free = new Int8Array(CELLS);
  const pool = new Uint8Array(g.max);
  const inPool = new Uint8Array(NN);
  const seen = new Uint8Array(NN);
  const poolCells = new Int8Array(g.max);
  const hist = new Float64Array(H);
  const seatOf = new Map(seats.map((s, i) => [s.userId, i + 1]));

  seats.forEach((seat, si) => {
    if (seat.mate) return;
    const b = si + 1;
    hist.fill(0);
    const patternTotal = seat.patterns ? seat.patterns.reduce((a, w) => a + w, 0) : 0;
    let samples = 0;
    while (samples < perSeat && (samples < OPP_SAMPLES_FLOOR || !outOfTime())) {
      samples++;
      const lg = LABEL_GRID[sampleIndex(seat.label.post, 1, rng)];
      let done = 0;
      if (patternTotal > 0 && rng() < patternTotal) {
        // One of the boards they may have typed in order.
        pos.set(patternPos[sampleIndex(seat.patterns!, patternTotal, rng)]);
        startMarks.fill(0);
        for (const n of view.calledNumbers) done = markCell(g, startMarks, done, pos[n]);
      } else {
        for (let attempt = 0; attempt < SAMPLE_RETRIES; attempt++) {
          taken.fill(0);
          seen.fill(0);
          startMarks.fill(0);
          done = 0;
          for (const call of view.calls) {
            if (seen[call.number]) continue;
            let nFree = 0;
            for (let c = 0; c < CELLS; c++) if (!taken[c]) free[nFree++] = c;
            let cell = free[Math.floor(rng() * nFree)];
            if (seatOf.get(call.byUserId) === b && !call.auto) {
              // Was this call about their board, or about its label?
              let rank = 0;
              for (let n = 1; n < call.number; n++) if (!seen[n]) rank++;
              const labelP = lg.m * rankProb(lg.lambda, rank, nFree);
              const boardP = (1 - lg.m) / nFree;
              if (rng() * (labelP + boardP) < boardP) cell = free[greedyIndex(g, free, nFree, startMarks, done, rng)];
            }
            seen[call.number] = 1;
            taken[cell] = 1;
            pos[call.number] = cell;
            done = markCell(g, startMarks, done, cell);
          }
          // A Blind game hides their count: all we know is they haven't won yet.
          if (seat.linesCompleted === null ? done < g.linesToWin : done === seat.linesCompleted) break;
        }
        let nFree = 0;
        for (let c = 0; c < CELLS; c++) if (!taken[c]) free[nFree++] = c;
        for (const n of remaining) {
          const j = Math.floor(rng() * nFree);
          pos[n] = free[j];
          free[j] = free[--nFree];
        }
      }
      // Play on: their turns greedy (or by label, per the sampled bias),
      // everyone else's calls uniform as far as their board is concerned.
      marks.set(startMarks);
      let nPool = 0;
      inPool.fill(0);
      for (const n of remaining) {
        pool[nPool++] = n;
        inPool[n] = 1;
      }
      let t = H - 1;
      for (let j = c0; nPool > 0; j++) {
        const caller = j === c0 ? 0 : rot[(j - c0 - 1) % P];
        let i: number;
        if (caller !== b) {
          i = Math.floor(rng() * nPool);
        } else if (lg.m > 0 && rng() < lg.m) {
          const r = sampleRank(lg.lambda, nPool, rng);
          let n = 0;
          for (let rank = -1; rank < r; ) if (inPool[++n]) rank++;
          i = pool.indexOf(n);
        } else {
          for (let q = 0; q < nPool; q++) poolCells[q] = pos[pool[q]];
          i = greedyIndex(g, poolCells, nPool, marks, done, rng);
        }
        const x = pool[i];
        pool[i] = pool[--nPool];
        inPool[x] = 0;
        done = markCell(g, marks, done, pos[x]);
        if (done >= g.linesToWin) {
          t = j + 1;
          break;
        }
      }
      hist[t]++;
    }
    let cum = 0;
    for (let t = 0; t < H; t++) {
      const atLeast = 1 - cum / samples;
      cum += hist[t];
      survive[t] *= 1 - cum / samples;
      surviveOrTie[t] *= atLeast;
    }
  });
  for (let t = 0; t < H; t++) V[t] = survive[t] + 0.5 * (surviveOrTie[t] - survive[t]);
  return V;
}

/**
 * Exact endgame: a dynamic programme over every subset of our unmarked
 * cells. The state is which of them are marked; the number of calls so far,
 * hence whose turn it is, follows from that. Our turns take the best child,
 * opponents' turns average over children weighted by their calling model,
 * and a state with the winning lines is worth V[calls so far]. Returns the
 * value of calling each remaining number now.
 *
 * Bit i of a state is remaining[i] called (every unmarked cell of ours holds
 * a remaining number: the board is full). A line is complete in a state
 * exactly when the state holds every remaining number on it (`need`), so
 * the programme never builds a cell mask: at most DP_MAX_LEFT bits, on any
 * board size.
 */
function endgameValues(game: Game, myPos: Int8Array, V: Float64Array): Float64Array {
  const { g, remaining, seats, rot, c0, matePos } = game;
  const k = remaining.length;
  const P = seats.length + 1;
  const size = 1 << k;
  // Per team board (ours first, then each teammate's we see): the numbers left each line needs.
  const boards = [myPos, ...matePos];
  const needs = boards.map((pos) => {
    const indexOfCell = new Int8Array(g.cells).fill(-1);
    for (let i = 0; i < k; i++) indexOfCell[pos[remaining[i]]] = i;
    const need = new Int32Array(g.nl);
    g.lineCells.forEach((line, l) => {
      for (const c of line) if (indexOfCell[c] >= 0) need[l] |= 1 << indexOfCell[c];
    });
    return need;
  });
  const need = needs[0];
  const mateNeeds = needs.slice(1);
  const nl = g.nl;
  const toWin = g.linesToWin;
  const marked = new Uint8Array(size);
  for (let s = 1; s < size; s++) marked[s] = marked[s & (s - 1)] + 1;
  const tables = seats.map((s) => s.label.table);
  const NN = g.nn;
  const val = new Float64Array(size);
  for (let s = size - 1; s >= 1; s--) {
    const t = c0 + marked[s];
    let lines = 0;
    for (let l = 0; l < nl; l++) if ((s & need[l]) === need[l]) lines++;
    for (let m = 0; m < mateNeeds.length && lines < toWin; m++) {
      const mn = mateNeeds[m];
      let ml = 0;
      for (let l = 0; l < nl; l++) if ((s & mn[l]) === mn[l]) ml++;
      if (ml >= toWin) lines = ml;
    }
    if (lines >= toWin) {
      val[s] = V[t];
      continue;
    }
    const caller = rot[(t - c0 - 1) % P];
    if (caller === 0) {
      let best = -Infinity;
      for (let i = 0; i < k; i++) {
        const b = 1 << i;
        if (!(s & b) && val[s | b] > best) best = val[s | b];
      }
      val[s] = best;
    } else {
      // Children in ascending number order, so r is the number's rank among those left.
      const table = tables[caller - 1];
      const row = (k - marked[s]) * NN;
      let sum = 0;
      let r = 0;
      for (let i = 0; i < k; i++) {
        const b = 1 << i;
        if (!(s & b)) sum += table[row + r++] * val[s | b];
      }
      val[s] = sum;
    }
  }
  const out = new Float64Array(k);
  for (let i = 0; i < k; i++) out[i] = val[1 << i];
  return out;
}
