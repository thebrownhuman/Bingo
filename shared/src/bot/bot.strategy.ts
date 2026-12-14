/**
 * Bingo bot strategy: pure functions, no engine imports, no I/O.
 *
 * Game recap: every player arranges 1-25 on a 5x5 board; players take turns
 * calling an uncalled number, which marks that number on every board; first
 * to 5 completed lines (of 12: 5 rows, 5 cols, 2 diagonals) wins, and
 * simultaneous winners are co-winners.
 *
 * Everything here works from public information only, typed as `BotView`:
 * a subset of `gameEngine.toPublicState(party, botUserId)`, i.e. what a
 * player's own socket receives. The bot's own layout, the called numbers,
 * the call log (who called what, in order) and each player's public fields
 * (`linesCompleted` included: humans see it on screen). Never another
 * player's layout.
 *
 * All randomness goes through an injected `Rng` so tests and the benchmark
 * are reproducible.
 */
import { LINES_TO_WIN, NUMBERS_MAX, NUMBERS_MIN } from '../game/board.util';
import type { CallRecord, PublicPlayer } from '../types';
import { LethalOptions, chooseLethalCall } from './bot.lethal';
import { Rng, shuffleWith } from './bot.rng';

export type Level = 'easy' | 'normal' | 'hard' | 'lethal';
export const LEVELS: readonly Level[] = ['easy', 'normal', 'hard', 'lethal'];

export type { Rng } from './bot.rng';
export { seededRng, shuffleWith } from './bot.rng';

// ---------------------------------------------------------------------------
// Board geometry
// ---------------------------------------------------------------------------

const SIZE = 5;
const CELLS = SIZE * SIZE;
const ALL_NUMBERS: readonly number[] = Array.from({ length: NUMBERS_MAX - NUMBERS_MIN + 1 }, (_, i) => i + NUMBERS_MIN);

/** The 12 lines as lists of cell indices (row-major, index = row * 5 + col). */
export const LINES: readonly (readonly number[])[] = (() => {
  const lines: number[][] = [];
  for (let r = 0; r < SIZE; r++) lines.push(Array.from({ length: SIZE }, (_, c) => r * SIZE + c));
  for (let c = 0; c < SIZE; c++) lines.push(Array.from({ length: SIZE }, (_, r) => r * SIZE + c));
  lines.push(Array.from({ length: SIZE }, (_, i) => i * SIZE + i));
  lines.push(Array.from({ length: SIZE }, (_, i) => i * SIZE + (SIZE - 1 - i)));
  return lines;
})();

/** For each cell, the indices of the lines through it (2 for most cells, 3 on a diagonal, 4 for the centre). */
const CELL_LINES: readonly (readonly number[])[] = Array.from({ length: CELLS }, (_, cell) =>
  LINES.map((line, i) => (line.includes(cell) ? i : -1)).filter((i) => i >= 0)
);

/**
 * The smallest sets of cells that contain 5 complete lines, found by brute
 * force over all C(12,5) = 792 line combinations at load time. The minimum is
 * 16 cells (e.g. two outer rows, one off-centre column and both diagonals).
 */
const MIN_FIVE_LINE_UNIONS: readonly (readonly number[])[] = (() => {
  let best: number[][] = [];
  let bestSize = Infinity;
  const pick = (start: number, chosen: number[]) => {
    if (chosen.length === LINES_TO_WIN) {
      const cells = new Set<number>();
      for (const l of chosen) for (const c of LINES[l]) cells.add(c);
      if (cells.size < bestSize) {
        bestSize = cells.size;
        best = [];
      }
      if (cells.size === bestSize) best.push([...cells].sort((a, b) => a - b));
      return;
    }
    for (let l = start; l < LINES.length; l++) pick(l + 1, [...chosen, l]);
  };
  pick(0, []);
  return best;
})();

export const MIN_FIVE_LINE_CELLS = MIN_FIVE_LINE_UNIONS[0].length;

/** number -> cell index for a full layout (index 0 unused). */
function positions(layout: readonly (number | null)[]): Int8Array {
  const pos = new Int8Array(NUMBERS_MAX + 1).fill(-1);
  layout.forEach((n, cell) => {
    if (n !== null && n >= NUMBERS_MIN && n <= NUMBERS_MAX) pos[n] = cell;
  });
  return pos;
}

/** Marked cells per line on a board, given the called numbers. */
function lineMarks(pos: Int8Array, called: Iterable<number>): Int8Array {
  const marks = new Int8Array(LINES.length);
  for (const n of called) {
    const cell = pos[n];
    if (cell < 0) continue;
    for (const l of CELL_LINES[cell]) marks[l]++;
  }
  return marks;
}

function completedLines(marks: Int8Array): number {
  let done = 0;
  for (let l = 0; l < marks.length; l++) if (marks[l] === SIZE) done++;
  return done;
}

/** Lines that calling `n` would complete on this board. */
function gainOf(pos: Int8Array, marks: Int8Array, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let gain = 0;
  for (const l of CELL_LINES[cell]) if (marks[l] === SIZE - 1) gain++;
  return gain;
}

/**
 * How much a number advances unfinished lines on this board: a line reaching
 * k marks is worth 3^(k-1), so pushing a line from 3 to 4 marks counts three
 * times as much as pushing one from 2 to 3. Near-complete lines first.
 */
const SHAPE_WEIGHT = [0, 1, 3, 9, 27, 0];
function shapeOf(pos: Int8Array, marks: Int8Array, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let shape = 0;
  for (const l of CELL_LINES[cell]) {
    const m = marks[l];
    if (m < SIZE - 1) shape += SHAPE_WEIGHT[m + 1];
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/**
 * Numbers human callers tend to reach first. Players in a hurry, and kids,
 * call low numbers first and favourites like 7 early. Purely a prior: the
 * layout below is only tuned towards it.
 */
export const HUMAN_EARLY_NUMBERS: readonly number[] = Array.from({ length: 16 }, (_, i) => i + 1);

export type LayoutStyle = 'exploit' | 'random' | 'edge';

/** How many of the early numbers the 'edge' layout trades for late ones (2 measured best of 0, 1, 2, 4). */
export const EDGE_SWAPS = 2;

/**
 * The board style a bot picks in setup, from what is on screen: which other
 * seats are bots. Every level plays 'exploit' except `lethal` facing
 * exactly one other bot, which plays 'edge'.
 *
 * Why: the other bots' 'exploit' boards all put 1-16 on their five lines,
 * so two of them need exactly the same 16 numbers and most of their games
 * end in a co-win on call 16, whatever either one calls. 'Edge' is
 * 'exploit' with two of those early numbers swapped for late ones: lethal
 * then needs two numbers the other bot does not, calls them itself, and
 * finishes alone more often (lethal vs hard: 51% with 'exploit', 57% with
 * 'edge'). With two or more other bots it backfires: they call 1-16
 * between them faster than lethal gets turns for its two late numbers
 * (lethal vs 3 hard: 24% with 'exploit', 20% with 'edge'). Against people
 * only, 'exploit' stays, since its low-number edge is worth 1-2 points
 * more there than 'edge' (see docs/bot-poc.md).
 */
export function layoutStyleFor(level: Level, opponentIsBot: readonly boolean[]): LayoutStyle {
  return level === 'lethal' && opponentIsBot.filter(Boolean).length === 1 ? 'edge' : 'exploit';
}

/**
 * Picks the bot's board.
 *
 * Can layout matter when every call marks every board? Against callers who
 * pick numbers without regard to their labels (uniformly random callers, or
 * any strategy that depends only on board geometry, like `normal`/`hard`
 * against random boards), no: relabelling the bot's board is invisible to
 * them, so every layout has exactly the same win chance by symmetry. The
 * bot's own calls don't care either, since it picks the cells it needs
 * whatever numbers sit in them.
 *
 * It matters only when the callers are biased by label, and humans are:
 * they call low numbers or favourites first. So the 'exploit' layout puts
 * those likely-early numbers (1-16, shuffled) on a minimal 16-cell set that
 * holds 5 complete lines, and the rest anywhere. Against an ascending
 * caller this completes 5 lines by call 16, while a row-major 1..25 board
 * needs 21. Against unbiased callers it is exactly as good as random (the
 * symmetry argument), so the edge is free. It loses only against callers
 * biased the other way (high numbers first), which we have no reason to
 * expect. The benchmark measures both styles.
 *
 * 'edge' is 'exploit' with EDGE_SWAPS of the early numbers traded for
 * late ones; `lethal` plays it against exactly one other bot (see layoutStyleFor).
 */
export function chooseLayout(rng: Rng, style: LayoutStyle = 'exploit'): number[] {
  if (style === 'random') return shuffleWith(ALL_NUMBERS, rng);
  const union = MIN_FIVE_LINE_UNIONS[Math.floor(rng() * MIN_FIVE_LINE_UNIONS.length)];
  const inUnion = new Set(union);
  const others = Array.from({ length: CELLS }, (_, c) => c).filter((c) => !inUnion.has(c));
  const early = shuffleWith(HUMAN_EARLY_NUMBERS, rng);
  const earlySet = new Set(HUMAN_EARLY_NUMBERS);
  const late = shuffleWith(ALL_NUMBERS.filter((n) => !earlySet.has(n)), rng);
  if (style === 'edge') {
    for (let i = 0; i < EDGE_SWAPS; i++) [early[i], late[i]] = [late[i], early[i]];
  }
  const layout = new Array<number>(CELLS);
  shuffleWith(union, rng).forEach((cell, i) => (layout[cell] = early[i]));
  others.forEach((cell, i) => (layout[cell] = late[i]));
  return layout;
}

/**
 * Boards a human is likely to type when they don't bother to arrange one:
 * 1..25 by rows, by columns, snaking, or reversed. The `hard` bot keeps a
 * small belief that each opponent has one of these.
 */
export const PATTERNED_LAYOUTS: readonly (readonly number[])[] = (() => {
  const rowMajor = ALL_NUMBERS.slice();
  const colMajor = Array.from({ length: CELLS }, (_, cell) => (cell % SIZE) * SIZE + Math.floor(cell / SIZE) + 1);
  const snakeRows = Array.from({ length: CELLS }, (_, cell) => {
    const r = Math.floor(cell / SIZE);
    const c = cell % SIZE;
    return r * SIZE + (r % 2 === 0 ? c : SIZE - 1 - c) + 1;
  });
  const snakeCols = Array.from({ length: CELLS }, (_, cell) => {
    const r = Math.floor(cell / SIZE);
    const c = cell % SIZE;
    return c * SIZE + (c % 2 === 0 ? r : SIZE - 1 - r) + 1;
  });
  const rev = (l: number[]) => l.map((n) => NUMBERS_MAX + 1 - n);
  return [rowMajor, colMajor, snakeRows, snakeCols, rev(rowMajor), rev(colMajor)];
})();

// ---------------------------------------------------------------------------
// Calling
// ---------------------------------------------------------------------------

export type CallEntry = Pick<CallRecord, 'number' | 'byUserId'> & Partial<Pick<CallRecord, 'auto'>>;

/**
 * The strategy's only input: a subset of exactly what a player's socket
 * receives, `gameEngine.toPublicState(party, botUserId)`. The bot's own
 * board (`yourLayout`), the called numbers, the call log, and each player's
 * public fields. There is deliberately no field that could hold another
 * player's board: `PublicPlayer` has none, and object literals with extra
 * fields fail to type-check. The full `toPublicState` result is assignable
 * to this as is.
 */
export interface BotView {
  readonly yourLayout: readonly (number | null)[];
  readonly calledNumbers: readonly number[];
  readonly calls: readonly CallEntry[];
  readonly players: readonly Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'>[];
}

/** Internal, normalised form of a BotView for one seat. */
interface Ctx {
  selfId: string;
  layout: readonly (number | null)[];
  called: readonly number[];
  calls: readonly CallEntry[];
  opponentIds: readonly string[];
  /** Public linesCompleted per opponent. */
  opponentLines: Readonly<Record<string, number>>;
}

function toCtx(view: BotView, selfId: string): Ctx {
  const others = view.players.filter((p) => p.userId !== selfId);
  return {
    selfId,
    layout: view.yourLayout,
    called: view.calledNumbers,
    calls: view.calls,
    opponentIds: others.filter((p) => !p.quit).map((p) => p.userId),
    opponentLines: Object.fromEntries(others.map((p) => [p.userId, p.linesCompleted])),
  };
}

export function uncalledNumbers(called: readonly number[]): number[] {
  const set = new Set(called);
  return ALL_NUMBERS.filter((n) => !set.has(n));
}

const WIN_BONUS = 1_000_000;
const LINE_VALUE = 1_000;
/** Cells on more lines (diagonals, centre) keep more options open: a hair's worth of tie-break. */
const FLEX_VALUE = 0.01;

/**
 * `normal`'s score for calling `n`: an immediate win beats everything, then
 * lines completed now, then progress on the nearest-complete lines, then
 * cell flexibility. Higher is better.
 */
function normalScores(view: Ctx, candidates: readonly number[]): number[] {
  const pos = positions(view.layout);
  const marks = lineMarks(pos, view.called);
  const done = completedLines(marks);
  return candidates.map((n) => {
    const gain = gainOf(pos, marks, n);
    const win = done + gain >= LINES_TO_WIN ? WIN_BONUS : 0;
    const cell = pos[n];
    const flex = cell >= 0 ? CELL_LINES[cell].length * FLEX_VALUE : 0;
    return win + gain * LINE_VALUE + shapeOf(pos, marks, n) + flex;
  });
}

function argmaxWithTies(candidates: readonly number[], scores: readonly number[], rng: Rng): number {
  let best = -Infinity;
  let tied: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const s = scores[i];
    if (s > best + 1e-9) {
      best = s;
      tied = [candidates[i]];
    } else if (Math.abs(s - best) <= 1e-9) {
      tied.push(candidates[i]);
    }
  }
  return tied[Math.floor(rng() * tied.length)];
}

// ---- hard: opponent modelling --------------------------------------------

/**
 * Why this model, and why it is the only kind that can work:
 *
 * Every number still uncalled has the same public history: never called,
 * passed over at every turn. So against an opponent whose board is random
 * and whose calls depend only on board geometry (any sensible bot, most
 * humans who arrange their own board), every uncalled number is equally
 * likely to sit on their nearly finished lines. No call log can tell them
 * apart, and "avoid feeding the opponent" has nothing to grip: hard then
 * plays exactly like normal, by design.
 *
 * The edge exists only when the opponent's board is tied to the labels,
 * i.e. a human who typed 1..25 in order (or by columns, snaking, reversed).
 * Then numbers have known positions, and their calls show which lines they
 * chase. So per opponent we keep a tiny Bayesian belief:
 *   - hypotheses: "random board" (prior 0.7) or one of the 6 patterned
 *     boards (0.05 each);
 *   - likelihood of each of their non-auto calls: under "random", 1/|uncalled|
 *     (exact, by the symmetry above); under a patterned board B, a softmax
 *     (beta 2) over "progress of the best line through it" on B, mixed with
 *     20% uniform (humans are sloppy);
 *   - if the room shows their public line count, any B that disagrees with
 *     it is ruled out.
 * Danger of a candidate = expected lines it completes for opponents, plus a
 * big term for the probability it hands one of them the win. Cost: 6 boards
 * x one replay of at most 24 calls x 25 candidates per decision, well under
 * a millisecond. A Monte Carlo over plausible random boards would add
 * nothing, because of the symmetry, and would cost far more.
 */
const PATTERN_PRIOR = 0.05; // each of 6 => 0.3 total
const RANDOM_PRIOR = 1 - PATTERN_PRIOR * PATTERNED_LAYOUTS.length;
const SOFTMAX_BETA = 2;
const SLOPPINESS = 0.2;
const DANGER_PER_LINE = 300;
const DANGER_PER_WIN = 5_000;

const PATTERN_POS = PATTERNED_LAYOUTS.map((l) => positions(l));

/**
 * How a line-chasing human values `n` on board B: the progress of the best
 * line through it (marks after the call, 5 = completes it), plus 3 if it
 * wins. Coarser than normal's score on purpose: a person chasing a row calls
 * any number on it, not the one with the best secondary lines.
 */
function opponentGreedy(pos: Int8Array, marks: Int8Array, done: number, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let best = 0;
  for (const l of CELL_LINES[cell]) best = Math.max(best, marks[l] + 1);
  return best + (done + gainOf(pos, marks, n) >= LINES_TO_WIN ? 3 : 0);
}

/** Per opponent: posterior weights for each patterned board (the rest is "random board", which carries no danger signal). */
export function opponentBeliefs(publicView: BotView, selfId: string): Map<string, number[]> {
  const view = toCtx(publicView, selfId);
  const calls = view.calls;
  // Only players still in the game: a caller who quit or was kicked can no
  // longer win, so their old calls must not make us avoid numbers.
  const opponents = new Set<string>(view.opponentIds);

  // log-likelihood per opponent per hypothesis (index 0..5 patterns, 6 = random)
  const logLik = new Map<string, number[]>();
  for (const o of opponents) logLik.set(o, new Array(PATTERN_POS.length + 1).fill(0));

  const calledSoFar: number[] = [];
  const marksPerPattern = PATTERN_POS.map(() => new Int8Array(LINES.length));
  for (const call of calls) {
    const ll = logLik.get(call.byUserId);
    if (ll && !call.auto) {
      const remaining = uncalledNumbers(calledSoFar);
      ll[PATTERN_POS.length] += Math.log(1 / remaining.length);
      PATTERN_POS.forEach((pos, b) => {
        const marks = marksPerPattern[b];
        const done = completedLines(marks);
        const scores = remaining.map((n) => opponentGreedy(pos, marks, done, n));
        const max = Math.max(...scores);
        let z = 0;
        let mine = 0;
        remaining.forEach((n, i) => {
          const e = Math.exp(SOFTMAX_BETA * (scores[i] - max));
          z += e;
          if (n === call.number) mine = e;
        });
        const p = SLOPPINESS / remaining.length + (1 - SLOPPINESS) * (mine / z);
        ll[b] += Math.log(p);
      });
    }
    calledSoFar.push(call.number);
    PATTERN_POS.forEach((pos, b) => {
      const cell = pos[call.number];
      if (cell >= 0) for (const l of CELL_LINES[cell]) marksPerPattern[b][l]++;
    });
  }

  // Marks from numbers called outside the log (if a caller passes `called` without full `calls`).
  const loggedCount = calls.length;
  const finalMarks = loggedCount === view.called.length ? marksPerPattern : PATTERN_POS.map((pos) => lineMarks(pos, view.called));
  const doneOnPattern = finalMarks.map(completedLines);

  const beliefs = new Map<string, number[]>();
  for (const [o, ll] of logLik) {
    const publicLines = view.opponentLines[o];
    const logPost = ll.map((v, i) => {
      const prior = i === PATTERN_POS.length ? RANDOM_PRIOR : PATTERN_PRIOR;
      if (i < PATTERN_POS.length && publicLines !== undefined && doneOnPattern[i] !== publicLines) return -Infinity;
      return v + Math.log(prior);
    });
    const max = Math.max(...logPost);
    const w = logPost.map((v) => (v === -Infinity ? 0 : Math.exp(v - max)));
    const total = w.reduce((a, b) => a + b, 0);
    beliefs.set(o, w.slice(0, PATTERN_POS.length).map((v) => v / total));
  }
  return beliefs;
}

/** Expected harm of calling each candidate: lines and wins it hands to opponents with a guessable board. */
export function dangerScores(publicView: BotView, selfId: string, candidates: readonly number[]): number[] {
  const view = toCtx(publicView, selfId);
  const beliefs = opponentBeliefs(publicView, selfId);
  const danger = new Array(candidates.length).fill(0);
  if (beliefs.size === 0) return danger;
  const perPattern = PATTERN_POS.map((pos) => {
    const marks = lineMarks(pos, view.called);
    const done = completedLines(marks);
    return candidates.map((n) => {
      const gain = gainOf(pos, marks, n);
      return gain * DANGER_PER_LINE + (gain > 0 && done + gain >= LINES_TO_WIN ? DANGER_PER_WIN : 0);
    });
  });
  for (const weights of beliefs.values()) {
    weights.forEach((w, b) => {
      if (w < 1e-6) return;
      candidates.forEach((_, i) => (danger[i] += w * perPattern[b][i]));
    });
  }
  return danger;
}

/**
 * The number the bot calls on its turn. Always a legal (uncalled, 1-25)
 * number while any is left; throws only when none is. `lethal` lives in
 * bot.lethal.ts; it gets `hard`'s patterned-board beliefs from here.
 */
export function chooseCall(publicView: BotView, selfId: string, level: Level, rng: Rng = Math.random, lethal?: LethalOptions): number {
  const view = toCtx(publicView, selfId);
  const candidates = uncalledNumbers(view.called);
  if (candidates.length === 0) throw new Error('No numbers left to call.');
  if (level === 'easy') return candidates[Math.floor(rng() * candidates.length)];
  if (level === 'lethal') {
    return chooseLethalCall(publicView, selfId, rng, lethal, { boards: PATTERNED_LAYOUTS, beliefs: opponentBeliefs(publicView, selfId) });
  }
  const scores = normalScores(view, candidates);
  if (level === 'hard') {
    const danger = dangerScores(publicView, selfId, candidates);
    for (let i = 0; i < scores.length; i++) scores[i] -= danger[i];
  }
  return argmaxWithTies(candidates, scores, rng);
}

/** How many lines a layout has given the called numbers (re-exported for sims, avoids importing the engine). */
export function linesOn(layout: readonly number[], called: Iterable<number>): number {
  return completedLines(lineMarks(positions(layout), called));
}
