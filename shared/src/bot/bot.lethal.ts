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
 * 4. Opponent finish times come from sampled worlds (`sampleWorlds`): one
 *    board per opponent, consistent with the calls so far. A person's own
 *    calls are placed where a greedy caller would have put them (exactly the
 *    posterior for a greedy caller that breaks ties at random), other calls
 *    anywhere; a bot's board follows its known style (point 7). Samples that
 *    disagree with a public line count are retried. Each world then plays on
 *    to the end, every seat calling by its model on its own sampled board and
 *    we greedily on ours, all boards marked together, to see when the first
 *    opponent finishes. This makes the bot sharper when an opponent is close
 *    to winning.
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
 * 7. Point 1 assumes opponent boards are random arrangements. Bots' boards
 *    are not: every bot puts 1..k (k = 16 of 25, 24 of 36) on a smallest
 *    line set ('exploit'; 'edge' trades two of them for late numbers, and is
 *    what lethal plays against exactly one other bot, see `layoutStyleFor`
 *    in bot.strategy.ts). That is public knowledge about bots, and a seat's
 *    bot badge (`BotView.players[].bot`) is public too, as it is to any
 *    person at the table; we never see a bot's actual board. So:
 *    - A badged seat's sampled board puts each called number only on a cell
 *      of its class (on the line set, or off it), the set itself drawn per
 *      sample (and the traded numbers for 'edge'); a greedy bot's own calls
 *      go on its best such cell. It never gets hard's typed-in-order prior.
 *    - Endgame: numbers that would finish a rival bot's board right now are
 *      avoided (the worlds count how often each does).
 *    - With two or more rival bots, point 1 no longer holds: every number of
 *      1..k we call brings all of them closer at once, and they tend to
 *      finish together. So each number we could call now gets its own finish
 *      curve (the world replayed with that number first) and its own endgame
 *      run (`perCandidateValues`), and on 6x6, where the race is mostly
 *      settled before the endgame, the opening favours numbers that hold the
 *      bots back (`OPENING_DELAY_POW`). Against one bot this lost points and
 *      is off (the shared curve plus point 5 already leave the bot's numbers
 *      to it).
 *    Measured with `npm run bot:study` (docs/bot-poc.md, "Lethal v2"): +4 to
 *    +21 points at tables with 2+ other hard or normal bots, +5 to +7 at the
 *    4p mixed tables, nothing lost one-on-one or against people.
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
 *
 * Patterns (game/win.pattern.ts). A pattern room's geometry has one
 * single-cell "line" per pattern cell, all of them needed (`winRule`), so
 * everything above targets the pattern: the soft-min has one combination
 * (the pattern), counts are pattern cells, a bot's line set is the pattern
 * (its 1..k sit there), and the endgame programme counts the pattern cells
 * a state holds. One change of plan: a pattern can be won long before the
 * endgame programme starts (Four corners in 4 calls), so in a pattern game
 * the opening always samples the worlds too: it never hands a rival bot the
 * win when another number is left, and it favours numbers that hold rival
 * bots back (`PATTERN_DELAY_POW`, per-number curves with one rival bot too).
 */
import { GRID_SIZE, boardSizeOfCells, boardSpec } from '../game/board.util';
import { patternOf, winRule } from '../game/win.pattern';
import type { BoardSize, WinPattern } from '../types';
import { Rng } from './bot.rng';
import { exploitLineSets, layoutStyleFor, layoutSwapsFor, teammateLayouts, teammatesOf } from './bot.strategy';
import type { BotView, Level } from './bot.strategy';

/** Cells 0..LO_BITS-1 go in a set's `lo` word, the rest (6x6 only) in `hi`. */
const LO_BITS = 30;

/** One board size's lines and line combinations, as two-word cell masks. Built once per size. */
interface Geo {
  size: number;
  /** Classic, or the pattern whose cells are the lines (one each). */
  pattern: WinPattern;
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
  /** Cells per line: `size` in Classic, 1 in a pattern game. */
  lineLen: Int8Array;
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
  /** The smallest line sets (an 'exploit' board's 1..k go on one), as a 0/1 flag per cell, cells-long each. */
  lineSets: readonly Uint8Array[];
  /** Their size k (16 on 5x5). */
  lineSetSize: number;
}

function loBit(cell: number): number {
  return cell < LO_BITS ? 1 << cell : 0;
}

function hiBit(cell: number): number {
  return cell < LO_BITS ? 0 : 1 << (cell - LO_BITS);
}

const GEOS = new Map<string, Geo>();

function geo(size: BoardSize, pattern: WinPattern = 'classic'): Geo {
  const key = `${size}:${pattern}`;
  let g = GEOS.get(key);
  if (g) return g;
  const spec = boardSpec(size);
  const rule = winRule(size, pattern);
  const cells = spec.cells;
  const lineCells = rule.lines;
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
    if (k === rule.need) {
      comboLo.push(lo);
      comboHi.push(hi);
      return;
    }
    // Stop when too few lines are left (a pattern needs every one of its cells).
    for (let l = start; l <= nl - (rule.need - k); l++) pick(l + 1, k + 1, lo | lineLo[l], hi | lineHi[l]);
  };
  pick(0, 0, 0, 0);
  const cellCombos = Array.from({ length: cells }, (_, c) => {
    const out: number[] = [];
    for (let i = 0; i < comboLo.length; i++) if (comboLo[i] & loBit(c) || comboHi[i] & hiBit(c)) out.push(i);
    return Uint16Array.from(out);
  });
  const pw = new Float64Array(cells + 1);
  for (let k = 0; k <= cells; k++) pw[k] = Math.pow(SOFT_W, k);
  const sets = exploitLineSets(size, pattern);
  const lineSets = sets.map((set) => {
    const flags = new Uint8Array(cells);
    for (const c of set) flags[c] = 1;
    return flags;
  });
  g = {
    size,
    pattern,
    cells,
    max: spec.max,
    nn: spec.max + 1,
    linesToWin: rule.need,
    nl,
    lineCells,
    lineLen: Int8Array.from(lineCells.map((line) => line.length)),
    lineLo,
    lineHi,
    cellLineStart: Int8Array.from(starts),
    cellLineIds: Int8Array.from(ids),
    comboLo: Int32Array.from(comboLo),
    comboHi: Int32Array.from(comboHi),
    cellCombos,
    pw,
    lineSets,
    lineSetSize: sets[0].length,
  };
  GEOS.set(key, g);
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
/** The same for a bot's board, whose line set makes a mismatch likelier. */
const BOT_SAMPLE_RETRIES = 8;
/** Endgame penalty, in win probability, per line handed to an opponent who may have typed a patterned board. */
const PATTERN_LINE_PENALTY = 0.02;
/** Opening: fraction of a candidate's score lost per line it hands such an opponent. */
const PATTERN_LINE_DISCOUNT = 0.25;
/** With 2+ rival bots, every number left gets its own endgame run up to this many left, else only the top few. */
const PER_CANDIDATE_ALL = 11;
const PER_CANDIDATE_TOP = 5;
/**
 * Opening, per board size: scores are multiplied by (calls the rival bots
 * still need after this number / on average)^this. Tuned on 6x6 (2, 4, 8, 12,
 * 16 and 30 tried; 8 best). On 5x5 the opening is only 10 calls and it did
 * not help.
 */
const OPENING_DELAY_POW: Readonly<Record<number, number>> = { 5: 0, 6: 8 };
/** The same in a pattern game, any size, with one rival bot or more (tuned with `npm run bot:patterns`). */
export const PATTERN_DELAY_POW = 8;
/** Per-number finish curves need this many rival bots (with one, the shared curve plays as well; see bot-poc.md). */
const PER_CANDIDATE_MIN_BOTS = 2;
/** Endgame: a tie-break against numbers likely to finish a rival's board now (far below any real difference in win chance). */
const WIN_TIE_BREAK = 1e-9;

export const LETHAL_BUDGET_MS = 20;

export interface LethalOptions {
  /** Wall-clock budget in ms for sampling opponents' boards (the endgame programme itself is a fixed few ms). */
  budgetMs?: number;
  /** false: ignore the public bot badges and model every seat as a person (the study's ablation). Default true. */
  badges?: boolean;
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
    const l = g.cellLineIds[k];
    const m = marks[l];
    if (m === g.lineLen[l] - 1) gain++;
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
  for (let k = g.cellLineStart[cell]; k < end; k++) {
    const l = g.cellLineIds[k];
    if (++marks[l] === g.lineLen[l]) done++;
  }
  return done;
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

/** How a seat with a bot badge plays, as anyone can know it: its level's known board style and calling habit. */
interface BotModel {
  /** Its board is 'edge' (EDGE_SWAPS of 1..k traded for late numbers), else 'exploit' (one traded in a pattern room). */
  edge: boolean;
  /** It calls the best cell of its own board (normal, hard, lethal), else at random (easy). */
  greedy: boolean;
}

interface Seat {
  userId: string;
  /** On our team (a teams game): not a rival, its board (if we see it) is one of ours. */
  mate: boolean;
  /** A seat with a bot badge; null for a person. */
  bot: BotModel | null;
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
  /** Our board, number -> cell. */
  myPos: Int8Array;
}

/**
 * The public model of a seat with a bot badge, or null for a person. Its
 * board style follows from its level and who else is seated, exactly as the
 * bot itself picks it (`layoutStyleFor`): a fact about bots anyone can know.
 * Seats that left still count: they were there when boards were arranged.
 */
function botModel(view: BotView, userId: string): BotModel | null {
  const level: Level | undefined = view.players.find((p) => p.userId === userId)?.bot?.level;
  if (!level) return null;
  const othersBot = view.players.filter((p) => p.userId !== userId).map((p) => !!p.bot);
  return { edge: layoutStyleFor(level, othersBot) === 'edge', greedy: level !== 'easy' };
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

  // The board size is the bot's own board's: 25 cells for 5x5, 36 for 6x6; the pattern is the room's.
  const g = geo(boardSizeOfCells(view.yourLayout.length) ?? GRID_SIZE, patternOf(view.settings));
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
      const bot = opts.badges === false ? null : botModel(view, p.userId);
      return {
        userId: p.userId,
        mate,
        bot,
        linesCompleted: p.linesCompleted,
        label: fitLabelModel(g, view, p.userId),
        // A bot never types a board in order: hard's pattern posterior is for people.
        patterns: mate || bot ? undefined : patterns?.beliefs.get(p.userId),
      };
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
  const game: Game = { g, view, seats, rot, c0: view.calledNumbers.length, remaining, patternPos, matePos, myPos };
  const threat = patternThreat(game);

  let values: Float64Array;
  if (left > DP_MAX_LEFT) {
    // (No bot can be one number short this early: its line set needs at least 16 of 25, 24 of 36.)
    values = openingScores(game, myLo, myHi, myPos);
    for (let i = 0; i < left; i++) values[i] *= (1 - threat.win[i]) * Math.max(0, 1 - PATTERN_LINE_DISCOUNT * threat.lines[i]);
    // 6x6 with rival bots: the race against them is mostly decided before the endgame programme
    // starts (they need 24 numbers; it starts at 15 left), so favour numbers that hold them back.
    const rivalBots = seats.filter((s) => s.bot && !s.mate).length;
    if (g.pattern !== 'classic') {
      // A pattern can be won this early: never hand a rival the win, and hold rival bots back.
      const worlds = sampleWorlds(game, rng, () => now() - started > budgetMs, opts.maxSamples);
      const base = curveMass(worlds.V, game.c0);
      for (let i = 0; i < left; i++) {
        values[i] *= 1 - worlds.win[i];
        if (worlds.Vby && base > 0) values[i] *= Math.pow(curveMass(worlds.Vby[i], game.c0) / base, PATTERN_DELAY_POW);
        // Lowest of all, but still ordered: a number that hands the win over only when nothing else is left.
        values[i] -= WIN_TIE_BREAK * worlds.win[i];
      }
    } else {
      const alpha = OPENING_DELAY_POW[g.size] ?? 0;
      if (alpha > 0 && rivalBots >= PER_CANDIDATE_MIN_BOTS) {
        const worlds = sampleWorlds(game, rng, () => now() - started > budgetMs, opts.maxSamples);
        const base = curveMass(worlds.V, game.c0);
        if (worlds.Vby && base > 0) for (let i = 0; i < left; i++) values[i] *= Math.pow(curveMass(worlds.Vby[i], game.c0) / base, alpha);
      }
    }
  } else {
    const worlds = sampleWorlds(game, rng, () => now() - started > budgetMs, opts.maxSamples);
    values = endgameValues(game, myPos, worlds.V);
    if (worlds.Vby) values = perCandidateValues(game, myPos, worlds.V, worlds.Vby, values);
    for (let i = 0; i < left; i++) {
      const win = 1 - (1 - threat.win[i]) * (1 - worlds.win[i]);
      // The last term only breaks ties, e.g. in a lost position: still never hand a rival the win outright.
      values[i] = values[i] * (1 - win) - PATTERN_LINE_PENALTY * threat.lines[i] - WIN_TIE_BREAK * win;
    }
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

/** What the sampled worlds say: the finish curve and, per candidate, what it hands rival bots now. */
interface Worlds {
  /**
   * V[t] = value of us completing the winning lines (5, or 6 on 6x6) after
   * exactly t calls: the chance that every rival is still short of them by
   * then, plus half the chance that one completes on that same call (a
   * co-win).
   */
  V: Float64Array;
  /** Per remaining number: the chance that calling it now completes a rival bot's board. */
  win: Float64Array;
  /** With rival bots: V per remaining number, if we call it now (index as `remaining`). */
  Vby: Float64Array[] | null;
}

/**
 * Samples whole worlds: one board per rival, consistent with the calls so
 * far and its public line count, then the rest of the game with every seat
 * calling by its model, all boards marked together.
 *
 * Boards. A person's board is a random arrangement: their own calls go
 * where a greedy caller would have put them (or anywhere, when the sampled
 * label bias says the call was about its label), other calls anywhere; or,
 * with hard's posterior, one of the boards typed in order. A seat with a bot
 * badge arranged its board the way every bot does ('exploit', or 'edge' for
 * lethal facing exactly one other bot, see `layoutStyleFor`): a smallest
 * line set holds 1..k (two of them traded for late numbers on 'edge'). So
 * each sample draws a line set (and the traded numbers), and every called
 * number goes on a free cell of its own class: on the set or off it. A
 * greedy bot's own calls go on the best such cell.
 *
 * Play-on. Bots call the best cell of their sampled board (easy: at random),
 * people by their sampled label bias or else their sampled board, teammates
 * by label or at random, and we play our own board greedily. Since all seats
 * share one sequence of calls, the bots' shared habit (every bot needs
 * 1..k) shows: their calls advance each other and they finish together,
 * which independent per-seat samples cannot see.
 */
function sampleWorlds(game: Game, rng: Rng, outOfTime: () => boolean, maxSamples: number | undefined): Worlds {
  const { g, view, seats, rot, c0, remaining, patternPos, myPos } = game;
  const { cells: CELLS, nn: NN, nl: NL } = g;
  const H = g.max + 2;
  const left = remaining.length;
  const V = new Float64Array(H);
  const win = new Float64Array(left);
  // Teammates are no rivals: only the other team's boards are sampled.
  const rivals = seats.map((s, i) => i).filter((i) => !seats[i].mate);
  if (rivals.length === 0) {
    // Nobody left to race: sooner is simply better.
    for (let t = 0; t < V.length; t++) V[t] = 1 - t / H;
    return { V, win, Vby: null };
  }
  const P = seats.length + 1;
  const worldCap = Math.max(1, Math.min(maxSamples ?? Infinity, Math.max(OPP_SAMPLES_MIN, Math.floor(OPP_SAMPLES_TOTAL / rivals.length))));
  const R = rivals.length;
  // Per rival (index into `rivals`): its sampled board, marks and lines.
  const pos = rivals.map(() => new Int8Array(NN));
  const startMarks = rivals.map(() => new Int8Array(NL));
  const marks = rivals.map(() => new Int8Array(NL));
  const startDone = new Int32Array(R);
  const done = new Int32Array(R);
  const rivalOf = new Int32Array(P).fill(-1);
  rivals.forEach((si, r) => (rivalOf[si + 1] = r));
  const winHits = rivals.map(() => new Float64Array(left));
  // Per seat (1-based, 0 = us): its sampled label bias this world.
  const lgs: (typeof LABEL_GRID)[number][] = new Array(P);
  const seatOf = new Map(seats.map((s, i) => [s.userId, i + 1]));
  // Scratch.
  const taken = new Uint8Array(CELLS);
  const free = new Int8Array(CELLS);
  const freeOn = new Int8Array(CELLS);
  const freeOff = new Int8Array(CELLS);
  const seen = new Uint8Array(NN);
  const onSet = new Uint8Array(NN);
  const pool = new Uint8Array(g.max);
  const inPool = new Uint8Array(NN);
  const poolCells = new Int8Array(g.max);
  const ourStart = new Int8Array(NL);
  const ourMarks = new Int8Array(NL);
  let ourStartDone = 0;
  for (const n of view.calledNumbers) if (myPos[n] >= 0) ourStartDone = markCell(g, ourStart, ourStartDone, myPos[n]);
  const hist = new Float64Array(H);
  const k = g.lineSetSize;
  // With rival bots, the play-on runs to the end and is replayed once per number we could call now.
  // In a pattern game one rival bot is enough (see the header).
  const perCandidate = rivals.filter((si) => seats[si].bot).length >= (g.pattern !== 'classic' ? 1 : PER_CANDIDATE_MIN_BOTS);
  const histBy = perCandidate ? remaining.map(() => new Float64Array(H)) : [];
  const seq = new Uint8Array(left);
  const rmarks = new Int8Array(NL);

  /** A person's board, into pos[r] / startMarks[r]; returns its lines. */
  const samplePerson = (r: number, b: number, seat: Seat, lg: (typeof LABEL_GRID)[number]): number => {
    const p = pos[r];
    const sm = startMarks[r];
    const patternTotal = seat.patterns ? seat.patterns.reduce((a, w) => a + w, 0) : 0;
    let d = 0;
    if (patternTotal > 0 && rng() < patternTotal) {
      // One of the boards they may have typed in order.
      p.set(patternPos[sampleIndex(seat.patterns!, patternTotal, rng)]);
      sm.fill(0);
      for (const n of view.calledNumbers) d = markCell(g, sm, d, p[n]);
      return d;
    }
    for (let attempt = 0; attempt < SAMPLE_RETRIES; attempt++) {
      taken.fill(0);
      seen.fill(0);
      sm.fill(0);
      d = 0;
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
          if (rng() * (labelP + boardP) < boardP) cell = free[greedyIndex(g, free, nFree, sm, d, rng)];
        }
        seen[call.number] = 1;
        taken[cell] = 1;
        p[call.number] = cell;
        d = markCell(g, sm, d, cell);
      }
      // A Blind game hides their count: all we know is they haven't won yet.
      if (seat.linesCompleted === null ? d < g.linesToWin : d === seat.linesCompleted) break;
    }
    let nFree = 0;
    for (let c = 0; c < CELLS; c++) if (!taken[c]) free[nFree++] = c;
    for (const n of remaining) {
      const j = Math.floor(rng() * nFree);
      p[n] = free[j];
      free[j] = free[--nFree];
    }
    return d;
  };

  /** A bot's 'exploit'/'edge' board, into pos[r] / startMarks[r]; returns its lines. */
  const sampleBot = (r: number, b: number, seat: Seat, bot: BotModel): number => {
    const p = pos[r];
    const sm = startMarks[r];
    let d = 0;
    let nOn = 0;
    let nOff = 0;
    for (let attempt = 0; attempt < BOT_SAMPLE_RETRIES; attempt++) {
      const set = g.lineSets[Math.floor(rng() * g.lineSets.length)];
      for (let n = 1; n <= g.max; n++) onSet[n] = n <= k ? 1 : 0;
      {
        // 'edge': EDGE_SWAPS numbers of 1..k traded for as many late ones; 'exploit' in a pattern room: one
        // (which, we can't know; none in Full house).
        for (let s = 0; s < layoutSwapsFor(bot.edge ? 'edge' : 'exploit', g.max - k, g.pattern); s++) {
          let out = 1 + Math.floor(rng() * k);
          while (!onSet[out]) out = 1 + Math.floor(rng() * k);
          let into = k + 1 + Math.floor(rng() * (g.max - k));
          while (onSet[into]) into = k + 1 + Math.floor(rng() * (g.max - k));
          onSet[out] = 0;
          onSet[into] = 1;
        }
      }
      nOn = 0;
      nOff = 0;
      for (let c = 0; c < CELLS; c++) {
        if (set[c]) freeOn[nOn++] = c;
        else freeOff[nOff++] = c;
      }
      seen.fill(0);
      sm.fill(0);
      d = 0;
      for (const call of view.calls) {
        const n = call.number;
        if (seen[n]) continue;
        seen[n] = 1;
        const on = onSet[n] === 1;
        const list = on ? freeOn : freeOff;
        const len = on ? nOn : nOff;
        const j = bot.greedy && !call.auto && seatOf.get(call.byUserId) === b ? greedyIndex(g, list, len, sm, d, rng) : Math.floor(rng() * len);
        const cell = list[j];
        list[j] = list[len - 1];
        if (on) nOn--;
        else nOff--;
        p[n] = cell;
        d = markCell(g, sm, d, cell);
      }
      if (seat.linesCompleted === null ? d < g.linesToWin : d === seat.linesCompleted) break;
    }
    for (const n of remaining) {
      if (onSet[n]) {
        const j = Math.floor(rng() * nOn);
        p[n] = freeOn[j];
        freeOn[j] = freeOn[--nOn];
      } else {
        const j = Math.floor(rng() * nOff);
        p[n] = freeOff[j];
        freeOff[j] = freeOff[--nOff];
      }
    }
    return d;
  };

  /** Index into pool[0..nPool) of the k-th lowest number, k from the label model's geometric. */
  const labelPick = (lg: (typeof LABEL_GRID)[number], nPool: number): number => {
    const want = sampleRank(lg.lambda, nPool, rng);
    let n = 0;
    for (let rank = -1; rank < want; ) if (inPool[++n]) rank++;
    return pool.indexOf(n);
  };

  let worlds = 0;
  while (worlds < worldCap && (worlds < OPP_SAMPLES_FLOOR || !outOfTime())) {
    worlds++;
    for (let s = 1; s < P; s++) lgs[s] = LABEL_GRID[sampleIndex(seats[s - 1].label.post, 1, rng)];
    for (let r = 0; r < R; r++) {
      const si = rivals[r];
      const seat = seats[si];
      startDone[r] = seat.bot ? sampleBot(r, si + 1, seat, seat.bot) : samplePerson(r, si + 1, seat, lgs[si + 1]);
      if (!seat.bot) continue;
      // What each number would do for this bot right now.
      const hits = winHits[r];
      for (let i = 0; i < left; i++) {
        const cell = pos[r][remaining[i]];
        let gain = 0;
        const end = g.cellLineStart[cell + 1];
        for (let q = g.cellLineStart[cell]; q < end; q++) {
          const l = g.cellLineIds[q];
          if (startMarks[r][l] === g.lineLen[l] - 1) gain++;
        }
        if (gain > 0 && startDone[r] + gain >= g.linesToWin) hits[i]++;
      }
    }

    // Play on, every board at once.
    for (let r = 0; r < R; r++) {
      marks[r].set(startMarks[r]);
      done[r] = startDone[r];
    }
    ourMarks.set(ourStart);
    let ourDone = ourStartDone;
    let nPool = 0;
    inPool.fill(0);
    for (const n of remaining) {
      pool[nPool++] = n;
      inPool[n] = 1;
    }
    let t = H - 1;
    let nSeq = 0;
    for (let j = c0; nPool > 0; j++) {
      const caller = j === c0 ? 0 : rot[(j - c0 - 1) % P];
      let i: number;
      if (caller === 0) {
        for (let q = 0; q < nPool; q++) poolCells[q] = myPos[pool[q]];
        i = greedyIndex(g, poolCells, nPool, ourMarks, ourDone, rng);
      } else {
        const seat = seats[caller - 1];
        const r = rivalOf[caller];
        const lg = lgs[caller];
        if (seat.bot) {
          if (seat.bot.greedy && r >= 0) {
            for (let q = 0; q < nPool; q++) poolCells[q] = pos[r][pool[q]];
            i = greedyIndex(g, poolCells, nPool, marks[r], done[r], rng);
          } else i = Math.floor(rng() * nPool);
        } else if (lg.m > 0 && rng() < lg.m) {
          i = labelPick(lg, nPool);
        } else if (r >= 0) {
          for (let q = 0; q < nPool; q++) poolCells[q] = pos[r][pool[q]];
          i = greedyIndex(g, poolCells, nPool, marks[r], done[r], rng);
        } else i = Math.floor(rng() * nPool);
      }
      const x = pool[i];
      pool[i] = pool[--nPool];
      inPool[x] = 0;
      seq[nSeq++] = x;
      ourDone = markCell(g, ourMarks, ourDone, myPos[x]);
      let finished = false;
      for (let r = 0; r < R; r++) {
        done[r] = markCell(g, marks[r], done[r], pos[r][x]);
        if (done[r] >= g.linesToWin) finished = true;
      }
      if (finished && t === H - 1) {
        t = j + 1;
        if (!perCandidate) break;
      }
    }
    hist[t]++;
    // Each number we could call now: called first, the rest in the same order.
    for (let ci = 0; ci < histBy.length; ci++) {
      const first = remaining[ci];
      let tc = H - 1;
      for (let r = 0; r < R; r++) {
        rmarks.set(startMarks[r]);
        let d = markCell(g, rmarks, startDone[r], pos[r][first]);
        let at = c0 + 1;
        for (let q = 0; q < nSeq && d < g.linesToWin && at < tc; q++) {
          const x = seq[q];
          if (x === first) continue;
          at++;
          d = markCell(g, rmarks, d, pos[r][x]);
        }
        if (d >= g.linesToWin && at < tc) tc = at;
      }
      histBy[ci][tc]++;
    }
  }

  // P(no rival bot is handed the win by this number), over the bots.
  const keep = new Float64Array(left).fill(1);
  winHits.forEach((hits, r) => {
    if (!seats[rivals[r]].bot) return;
    for (let i = 0; i < left; i++) keep[i] *= 1 - hits[i] / worlds;
  });
  for (let i = 0; i < left; i++) win[i] = 1 - keep[i];
  const curve = (h: Float64Array, out: Float64Array) => {
    let cum = 0;
    for (let t = 0; t < H; t++) {
      const atLeast = 1 - cum / worlds;
      cum += h[t];
      const after = 1 - cum / worlds;
      out[t] = after + 0.5 * (atLeast - after);
    }
    return out;
  };
  curve(hist, V);
  return { V, win, Vby: perCandidate ? histBy.map((h) => curve(h, new Float64Array(H))) : null };
}

/** Sum of V over the calls still to come: the expected number of calls before the rivals finish (a co-win counting half). */
function curveMass(V: Float64Array, c0: number): number {
  let m = 0;
  for (let t = c0 + 1; t < V.length; t++) m += V[t];
  return m;
}

/**
 * With rival bots, each number we could call now has its own finish curve:
 * the programme is run again below that number, with its curve. To bound
 * the cost (2^(k-1) states each), only the most promising numbers get their
 * own run when many are left: ranked by the shared run's value times how
 * much later the rivals finish after that number. The others keep that
 * estimate.
 */
function perCandidateValues(game: Game, myPos: Int8Array, V: Float64Array, Vby: readonly Float64Array[], shared: Float64Array): Float64Array {
  const { remaining, c0 } = game;
  const k = remaining.length;
  const base = curveMass(V, c0);
  const out = new Float64Array(k);
  for (let i = 0; i < k; i++) out[i] = base > 0 ? (shared[i] * curveMass(Vby[i], c0)) / base : 0;
  const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => out[b] - out[a]);
  const runs = k <= PER_CANDIDATE_ALL ? k : PER_CANDIDATE_TOP;
  for (const i of order.slice(0, runs)) out[i] = endgameValues(game, myPos, Vby[i], 1 << i)[i];
  return out;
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
function endgameValues(game: Game, myPos: Int8Array, V: Float64Array, only = 0): Float64Array {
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
    // `only`: just the states below calling that number first (the rest stay 0).
    if (only && !(s & only)) continue;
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
