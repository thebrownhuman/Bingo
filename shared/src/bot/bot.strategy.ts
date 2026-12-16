/**
 * Bingo bot strategy: pure functions, no engine imports, no I/O.
 *
 * Game recap: every player arranges 1-25 on a 5x5 board; players take turns
 * calling an uncalled number, which marks that number on every board; first
 * to 5 completed lines (of 12: 5 rows, 5 cols, 2 diagonals) wins, and
 * simultaneous winners are co-winners. A 6x6 room plays 1-36, 14 lines, 6 to
 * win: everything here reads the size from the bot's own board (25 or 36
 * cells) and works the same way on both.
 *
 * Everything here works from public information only, typed as `BotView`:
 * a subset of `gameEngine.toPublicState(party, botUserId)`, i.e. what a
 * player's own socket receives. The bot's own layout, the called numbers,
 * the call log (who called what, in order) and each player's public fields
 * (`linesCompleted` included: humans see it on screen; null for the
 * counts a Blind game hides from this seat, as from a human). Never an
 * opponent's layout. In a teams game the view also names each seat's team
 * and carries the seat's teammates' boards (`yourTeammates`, as of the last
 * call), exactly what a person in that seat sees; `hard` and `lethal` then
 * play for the team (see "Teams" below).
 *
 * All randomness goes through an injected `Rng` so tests and the benchmark
 * are reproducible.
 *
 * Patterns (game/win.pattern.ts). A room playing a pattern reads as a board
 * whose "lines" are the pattern's cells, one cell each, all of them needed
 * (`winRule`). Everything below then plays the pattern as it is: progress
 * is pattern cells marked, a win is the whole pattern, 'exploit' puts the
 * early numbers on the pattern, and the danger models count pattern cells
 * handed to an opponent. The pattern comes from the view's public
 * `settings`; none means Classic.
 */
import { GRID_SIZE, NUMBERS_MIN, boardSizeOfCells, boardSpec } from '../game/board.util';
import { patternOf, winRule } from '../game/win.pattern';
import type { BoardSize, CallRecord, PublicPlayer, TeamId, WinPattern } from '../types';
import { LethalOptions, chooseLethalCall } from './bot.lethal';
import { Rng, shuffleWith } from './bot.rng';

export type Level = 'easy' | 'normal' | 'hard' | 'lethal';
export const LEVELS: readonly Level[] = ['easy', 'normal', 'hard', 'lethal'];

export type { Rng } from './bot.rng';
export { seededRng, shuffleWith } from './bot.rng';

// ---------------------------------------------------------------------------
// Board geometry
// ---------------------------------------------------------------------------

/** Everything the strategy needs about one board size, built once per size. */
interface Geometry {
  size: BoardSize;
  pattern: WinPattern;
  cells: number;
  max: number;
  linesToWin: number;
  allNumbers: readonly number[];
  /** The lines as lists of cell indices (row-major, index = row * size + col). */
  lines: readonly (readonly number[])[];
  /** Cells per line: `size` in Classic, 1 for a pattern's single-cell lines. */
  lineLen: Int8Array;
  /** For each cell, the indices of the lines through it. */
  cellLines: readonly (readonly number[])[];
  /** The smallest sets of cells that hold `linesToWin` complete lines (see `minUnions`). */
  minUnions: readonly (readonly number[])[];
  /** The numbers 'exploit' puts on such a set: 1..(its size). */
  early: readonly number[];
  /** Boards a human might type in order (see PATTERNED_LAYOUTS). */
  patterned: readonly (readonly number[])[];
  patternPos: readonly Int8Array[];
  /** Every combination of `linesToWin` lines as a two-word cell set (cells 0-29 in lo, 30-35 in hi): for teams. */
  comboLo: Int32Array;
  comboHi: Int32Array;
}

/** Cells 0..LO_BITS-1 go in a set's `lo` word, the rest (6x6 only) in `hi`, as in bot.lethal.ts. */
const LO_BITS = 30;

function lineCombos(lines: readonly (readonly number[])[], linesToWin: number): { lo: Int32Array; hi: Int32Array } {
  const lineLo = lines.map((line) => line.reduce((m, c) => (c < LO_BITS ? m | (1 << c) : m), 0));
  const lineHi = lines.map((line) => line.reduce((m, c) => (c < LO_BITS ? m : m | (1 << (c - LO_BITS))), 0));
  const lo: number[] = [];
  const hi: number[] = [];
  const pick = (start: number, k: number, l: number, h: number) => {
    if (k === linesToWin) {
      lo.push(l);
      hi.push(h);
      return;
    }
    // Not enough lines left to reach linesToWin: a pattern needs all of its up to 36.
    for (let i = start; i <= lines.length - (linesToWin - k); i++) pick(i + 1, k + 1, l | lineLo[i], h | lineHi[i]);
  };
  pick(0, 0, 0, 0);
  return { lo: Int32Array.from(lo), hi: Int32Array.from(hi) };
}

/**
 * The smallest sets of cells that contain `linesToWin` complete lines, found
 * by brute force over every line combination (C(12,5) = 792 on 5x5, C(14,6) =
 * 3003 on 6x6). The minimum is 16 cells on 5x5 (e.g. two outer rows, one
 * off-centre column and both diagonals).
 */
function minUnions(lines: readonly (readonly number[])[], linesToWin: number): number[][] {
  let best: number[][] = [];
  let bestSize = Infinity;
  const pick = (start: number, chosen: number[]) => {
    if (chosen.length === linesToWin) {
      const cells = new Set<number>();
      for (const l of chosen) for (const c of lines[l]) cells.add(c);
      if (cells.size < bestSize) {
        bestSize = cells.size;
        best = [];
      }
      if (cells.size === bestSize) best.push([...cells].sort((a, b) => a - b));
      return;
    }
    for (let l = start; l <= lines.length - (linesToWin - chosen.length); l++) pick(l + 1, [...chosen, l]);
  };
  pick(0, []);
  return best;
}

/** 1..max by rows, by columns, snaking both ways, and the first two reversed. */
function patternedLayouts(size: number, max: number): number[][] {
  const cells = size * size;
  const rowMajor = Array.from({ length: cells }, (_, i) => i + 1);
  const colMajor = Array.from({ length: cells }, (_, cell) => (cell % size) * size + Math.floor(cell / size) + 1);
  const snakeRows = Array.from({ length: cells }, (_, cell) => {
    const r = Math.floor(cell / size);
    const c = cell % size;
    return r * size + (r % 2 === 0 ? c : size - 1 - c) + 1;
  });
  const snakeCols = Array.from({ length: cells }, (_, cell) => {
    const r = Math.floor(cell / size);
    const c = cell % size;
    return c * size + (c % 2 === 0 ? r : size - 1 - r) + 1;
  });
  const rev = (l: number[]) => l.map((n) => max + 1 - n);
  return [rowMajor, colMajor, snakeRows, snakeCols, rev(rowMajor), rev(colMajor)];
}

const GEOMETRY = new Map<string, Geometry>();

function geometry(size: BoardSize, pattern: WinPattern = 'classic'): Geometry {
  const key = `${size}:${pattern}`;
  let g = GEOMETRY.get(key);
  if (!g) {
    const spec = boardSpec(size);
    const rule = winRule(size, pattern);
    const lines = rule.lines;
    const unions = minUnions(lines, rule.need);
    const patterned = patternedLayouts(size, spec.max);
    g = {
      size,
      pattern,
      cells: spec.cells,
      max: spec.max,
      linesToWin: rule.need,
      allNumbers: Array.from({ length: spec.max - NUMBERS_MIN + 1 }, (_, i) => i + NUMBERS_MIN),
      lines,
      lineLen: Int8Array.from(lines.map((line) => line.length)),
      cellLines: Array.from({ length: spec.cells }, (_, cell) => lines.map((line, i) => (line.includes(cell) ? i : -1)).filter((i) => i >= 0)),
      minUnions: unions,
      early: Array.from({ length: unions[0].length }, (_, i) => i + 1),
      patterned,
      patternPos: [],
      comboLo: new Int32Array(0),
      comboHi: new Int32Array(0),
    };
    const combos = lineCombos(lines, rule.need);
    g.comboLo = combos.lo;
    g.comboHi = combos.hi;
    const built = g;
    g.patternPos = patterned.map((l) => positions(built, l));
    GEOMETRY.set(key, g);
  }
  return g;
}

/** The geometry of the board a layout belongs to (25 cells: 5x5, 36: 6x6) under a pattern (Classic by default). */
function geometryOf(layout: readonly (number | null)[], pattern: WinPattern = 'classic'): Geometry {
  return geometry(boardSizeOfCells(layout.length) ?? GRID_SIZE, pattern);
}

const G5 = geometry(5);

/** The 12 lines of a 5x5 board as lists of cell indices (row-major, index = row * 5 + col). */
export const LINES: readonly (readonly number[])[] = G5.lines;

export const MIN_FIVE_LINE_CELLS = G5.minUnions[0].length;

/** number -> cell index for a full layout (index 0 unused). */
function positions(g: Geometry, layout: readonly (number | null)[]): Int8Array {
  const pos = new Int8Array(g.max + 1).fill(-1);
  layout.forEach((n, cell) => {
    if (n !== null && n >= NUMBERS_MIN && n <= g.max) pos[n] = cell;
  });
  return pos;
}

/** Marked cells per line on a board, given the called numbers. */
function lineMarks(g: Geometry, pos: Int8Array, called: Iterable<number>): Int8Array {
  const marks = new Int8Array(g.lines.length);
  for (const n of called) {
    const cell = pos[n];
    if (cell === undefined || cell < 0) continue;
    for (const l of g.cellLines[cell]) marks[l]++;
  }
  return marks;
}

function completedLines(g: Geometry, marks: Int8Array): number {
  let done = 0;
  for (let l = 0; l < marks.length; l++) if (marks[l] === g.lineLen[l]) done++;
  return done;
}

/** Lines that calling `n` would complete on this board. */
function gainOf(g: Geometry, pos: Int8Array, marks: Int8Array, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let gain = 0;
  for (const l of g.cellLines[cell]) if (marks[l] === g.lineLen[l] - 1) gain++;
  return gain;
}

/**
 * How much a number advances unfinished lines on this board: a line reaching
 * k marks is worth 3^(k-1), so pushing a line from 3 to 4 marks counts three
 * times as much as pushing one from 2 to 3. Near-complete lines first.
 * (Index 5 only comes up on a 6x6 board.)
 */
const SHAPE_WEIGHT = [0, 1, 3, 9, 27, 81];
function shapeOf(g: Geometry, pos: Int8Array, marks: Int8Array, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let shape = 0;
  for (const l of g.cellLines[cell]) {
    const m = marks[l];
    if (m < g.lineLen[l] - 1) shape += SHAPE_WEIGHT[m + 1];
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/**
 * Numbers human callers tend to reach first. Players in a hurry, and kids,
 * call low numbers first and favourites like 7 early. Purely a prior: the
 * layout below is only tuned towards it. (These are 5x5's; a 6x6 board
 * uses as many as its smallest six-line set has cells.)
 */
export const HUMAN_EARLY_NUMBERS: readonly number[] = G5.early;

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
 *
 * `size` 6 arranges a 6x6 board (1-36) the same way, on its smallest
 * six-line set. A pattern room puts the early numbers on the pattern (all of
 * them for Full house, where 'exploit' is a random board).
 */
export function chooseLayout(rng: Rng, style: LayoutStyle = 'exploit', size: BoardSize = GRID_SIZE, pattern: WinPattern = 'classic'): number[] {
  const g = geometry(size, pattern);
  if (style === 'random') return shuffleWith(g.allNumbers, rng);
  const union = g.minUnions[Math.floor(rng() * g.minUnions.length)];
  const inUnion = new Set(union);
  const others = Array.from({ length: g.cells }, (_, c) => c).filter((c) => !inUnion.has(c));
  const early = shuffleWith(g.early, rng);
  const earlySet = new Set(g.early);
  const late = shuffleWith(g.allNumbers.filter((n) => !earlySet.has(n)), rng);
  for (let i = 0; i < layoutSwapsFor(style, late.length, pattern); i++) [early[i], late[i]] = [late[i], early[i]];
  const layout = new Array<number>(g.cells);
  shuffleWith(union, rng).forEach((cell, i) => (layout[cell] = early[i]));
  others.forEach((cell, i) => (layout[cell] = late[i]));
  return layout;
}

/**
 * The smallest line sets of a board size (16 cells on 5x5), as cell lists:
 * an 'exploit' or 'edge' board puts 1..(their size) on one of them. Public
 * knowledge of how every bot arranges its board; `lethal` samples other
 * bots' boards from it.
 */
export function exploitLineSets(size: BoardSize, pattern: WinPattern = 'classic'): readonly (readonly number[])[] {
  return geometry(size, pattern).minUnions;
}

/** Early numbers an 'edge' board trades: EDGE_SWAPS, or fewer when there aren't that many late ones (Full house has none). */
export function edgeSwapsFor(lateCount: number): number {
  return Math.min(EDGE_SWAPS, lateCount);
}

/**
 * Early numbers an 'exploit' board trades for late ones in a pattern room:
 * one. Every bot puts the lowest numbers on the same shape, so without it two
 * bots hold the very same numbers there and every all-bot pattern game ends
 * in a co-win (one swap each makes them need different late numbers). Classic
 * needs none: there the line sets differ. Full house has no late numbers.
 */
export const PATTERN_EXPLOIT_SWAPS = 1;

/** How many early numbers a board of this style trades for late ones. */
export function layoutSwapsFor(style: LayoutStyle, lateCount: number, pattern: WinPattern = 'classic'): number {
  if (style === 'edge') return edgeSwapsFor(lateCount);
  if (style === 'exploit' && pattern !== 'classic') return Math.min(PATTERN_EXPLOIT_SWAPS, lateCount);
  return 0;
}

/**
 * Boards a human is likely to type when they don't bother to arrange one:
 * 1..25 by rows, by columns, snaking, or reversed. The `hard` bot keeps a
 * small belief that each opponent has one of these. (5x5's; a 6x6 room's
 * are the same patterns over 1..36, see `patternedBoards`.)
 */
export const PATTERNED_LAYOUTS: readonly (readonly number[])[] = G5.patterned;

/** The patterned boards for a board size. */
export function patternedBoards(size: BoardSize): readonly (readonly number[])[] {
  return geometry(size).patterned;
}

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
  /**
   * `team` only in a teams game (public: everyone sees who is on which team).
   * `bot`: the seat's public bot badge (its level), null or absent for a
   * person. `lethal` uses it to model that seat's board style (see
   * bot.lethal.ts); the other levels ignore it.
   */
  readonly players: readonly (Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'> & { readonly team?: TeamId | null; readonly bot?: { readonly level: Level } | null })[];
  /** A teams game: this seat's teammates' boards, as a person in the seat sees them (never an opponent's). */
  readonly yourTeammates?: readonly { readonly userId: string; readonly layout: readonly (number | null)[] }[];
  /** The room's public settings: only the pattern is read (none, or no settings: Classic). */
  readonly settings?: { readonly pattern?: WinPattern };
}

/** Internal, normalised form of a BotView for one seat. */
interface Ctx {
  /** The board size, read from the bot's own board. */
  g: Geometry;
  selfId: string;
  layout: readonly (number | null)[];
  called: readonly number[];
  calls: readonly CallEntry[];
  /** Seats still in the game on the other side: everyone else outside teams, the other team in a teams game. */
  opponentIds: readonly string[];
  /** Public linesCompleted per opponent; null when the room hides it (Blind mode). */
  opponentLines: Readonly<Record<string, number | null>>;
  /** Teammates still in the game (a teams game), in seat order. */
  mateIds: readonly string[];
  /** The teammates' boards this seat can see (full boards of this size only), in `mateIds` order where known. */
  mateBoards: readonly (readonly number[])[];
}

/** The teammates of `selfId` in this view (players still in the game on the same team), empty outside teams. */
export function teammatesOf(view: Pick<BotView, 'players'>, selfId: string): string[] {
  const team = view.players.find((p) => p.userId === selfId)?.team;
  if (!team) return [];
  return view.players.filter((p) => p.userId !== selfId && !p.quit && p.team === team).map((p) => p.userId);
}

/** The visible teammates' boards that can be planned on: full boards of the bot's own size. */
export function teammateLayouts(view: BotView, selfId: string): number[][] {
  const mates = new Set(teammatesOf(view, selfId));
  const cells = view.yourLayout.length;
  const size = boardSizeOfCells(cells);
  if (size === null || mates.size === 0 || !view.yourTeammates) return [];
  const max = boardSpec(size).max;
  return view.yourTeammates
    .filter((t) => mates.has(t.userId) && t.layout.length === cells && new Set(t.layout).size === cells && t.layout.every((n) => n !== null && n >= NUMBERS_MIN && n <= max))
    .map((t) => [...(t.layout as readonly number[])]);
}

function toCtx(view: BotView, selfId: string): Ctx {
  const others = view.players.filter((p) => p.userId !== selfId);
  const mateIds = teammatesOf(view, selfId);
  const mates = new Set(mateIds);
  return {
    g: geometryOf(view.yourLayout, patternOf(view.settings)),
    selfId,
    layout: view.yourLayout,
    called: view.calledNumbers,
    calls: view.calls,
    opponentIds: others.filter((p) => !p.quit && !mates.has(p.userId)).map((p) => p.userId),
    opponentLines: Object.fromEntries(others.filter((p) => !mates.has(p.userId)).map((p) => [p.userId, p.linesCompleted])),
    mateIds,
    mateBoards: mateIds.length > 0 ? teammateLayouts(view, selfId) : [],
  };
}

/** The numbers not called yet, of 1-25 (or 1-36 with `size` 6). */
export function uncalledNumbers(called: readonly number[], size: BoardSize = GRID_SIZE): number[] {
  const set = new Set(called);
  return geometry(size).allNumbers.filter((n) => !set.has(n));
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
  const g = view.g;
  const pos = positions(g, view.layout);
  const marks = lineMarks(g, pos, view.called);
  const done = completedLines(g, marks);
  return candidates.map((n) => {
    const gain = gainOf(g, pos, marks, n);
    const win = done + gain >= g.linesToWin ? WIN_BONUS : 0;
    const cell = pos[n];
    const flex = cell >= 0 ? g.cellLines[cell].length * FLEX_VALUE : 0;
    return win + gain * LINE_VALUE + shapeOf(g, pos, marks, n) + flex;
  });
}

// ---- teams ---------------------------------------------------------------

/**
 * Teams. The team wins when any one of its boards finishes, so a team-aware
 * bot plays every team board it can see (its own and its teammates', from
 * `yourTeammates`) as one, and its teammates are no threat: they leave the
 * opponent model (`opponentIds`; their calls and counts no longer make it
 * avoid numbers). Used by `hard` here and by `lethal` (bot.lethal.ts);
 * `easy` and `normal` don't model anyone and stay as they are.
 *
 * `hard`'s call in a teams game: `normal`'s score on each team board,
 * weighted by how far that board is behind the team's leader (TEAM_LEAD_DECAY
 * per cell more it needs to finish), so the board nearest to finishing is
 * the one pushed, and any number that finishes any team board wins. Minus
 * the usual danger, now for the other team only.
 */
export const TEAM_LEAD_DECAY = 0.3;

/** Fewest unmarked cells between this board and the winning lines, or the pattern (0: finished). */
export function cellsShort(layout: readonly (number | null)[], called: Iterable<number>, pattern: WinPattern = 'classic'): number {
  const g = geometryOf(layout, pattern);
  const pos = positions(g, layout);
  let lo = 0;
  let hi = 0;
  for (const n of called) {
    const c = pos[n];
    if (c === undefined || c < 0) continue;
    if (c < LO_BITS) lo |= 1 << c;
    else hi |= 1 << (c - LO_BITS);
  }
  let best = Infinity;
  for (let i = 0; i < g.comboLo.length; i++) {
    const k = popcountWord(g.comboLo[i] & ~lo) + popcountWord(g.comboHi[i] & ~hi);
    if (k < best) best = k;
  }
  return best;
}

function popcountWord(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** `hard`'s team-aware base score (see above). Higher is better. */
function teamScores(view: Ctx, candidates: readonly number[]): number[] {
  const g = view.g;
  const boards = [view.layout, ...view.mateBoards].map((layout) => {
    const pos = positions(g, layout);
    const marks = lineMarks(g, pos, view.called);
    return { pos, marks, done: completedLines(g, marks), short: cellsShort(layout, view.called, g.pattern) };
  });
  const lead = Math.min(...boards.map((b) => b.short));
  const weight = boards.map((b) => Math.pow(TEAM_LEAD_DECAY, b.short - lead));
  return candidates.map((n) => {
    let win = false;
    let score = 0;
    boards.forEach((b, i) => {
      const gain = gainOf(g, b.pos, b.marks, n);
      if (b.done + gain >= g.linesToWin) win = true;
      const cell = b.pos[n];
      const flex = cell >= 0 ? g.cellLines[cell].length * FLEX_VALUE : 0;
      score += weight[i] * (gain * LINE_VALUE + shapeOf(g, b.pos, b.marks, n) + flex);
    });
    return (win ? WIN_BONUS : 0) + score;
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
 *     it is ruled out (a Blind game shows none: nothing is ruled out).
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

/**
 * How a line-chasing human values `n` on board B: the progress of the best
 * line through it (marks after the call, 5 = completes it), plus 3 if it
 * wins. Coarser than normal's score on purpose: a person chasing a row calls
 * any number on it, not the one with the best secondary lines.
 */
function opponentGreedy(g: Geometry, pos: Int8Array, marks: Int8Array, done: number, n: number): number {
  const cell = pos[n];
  if (cell < 0) return 0;
  let best = 0;
  for (const l of g.cellLines[cell]) best = Math.max(best, marks[l] + 1);
  return best + (done + gainOf(g, pos, marks, n) >= g.linesToWin ? 3 : 0);
}

/** Per opponent: posterior weights for each patterned board (the rest is "random board", which carries no danger signal). */
export function opponentBeliefs(publicView: BotView, selfId: string): Map<string, number[]> {
  const view = toCtx(publicView, selfId);
  const g = view.g;
  const PATTERN_POS = g.patternPos;
  const calls = view.calls;
  // Only players still in the game: a caller who quit or was kicked can no
  // longer win, so their old calls must not make us avoid numbers.
  const opponents = new Set<string>(view.opponentIds);

  // log-likelihood per opponent per hypothesis (index 0..5 patterns, 6 = random)
  const logLik = new Map<string, number[]>();
  for (const o of opponents) logLik.set(o, new Array(PATTERN_POS.length + 1).fill(0));

  const calledSoFar: number[] = [];
  const marksPerPattern = PATTERN_POS.map(() => new Int8Array(g.lines.length));
  for (const call of calls) {
    const ll = logLik.get(call.byUserId);
    if (ll && !call.auto) {
      const remaining = uncalledNumbers(calledSoFar, g.size);
      ll[PATTERN_POS.length] += Math.log(1 / remaining.length);
      PATTERN_POS.forEach((pos, b) => {
        const marks = marksPerPattern[b];
        const done = completedLines(g, marks);
        const scores = remaining.map((n) => opponentGreedy(g, pos, marks, done, n));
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
      if (cell >= 0) for (const l of g.cellLines[cell]) marksPerPattern[b][l]++;
    });
  }

  // Marks from numbers called outside the log (if a caller passes `called` without full `calls`).
  const loggedCount = calls.length;
  const finalMarks = loggedCount === view.called.length ? marksPerPattern : PATTERN_POS.map((pos) => lineMarks(g, pos, view.called));
  const doneOnPattern = finalMarks.map((marks) => completedLines(g, marks));

  const beliefs = new Map<string, number[]>();
  for (const [o, ll] of logLik) {
    const publicLines = view.opponentLines[o];
    const logPost = ll.map((v, i) => {
      const prior = i === PATTERN_POS.length ? RANDOM_PRIOR : PATTERN_PRIOR;
      if (i < PATTERN_POS.length && publicLines != null && doneOnPattern[i] !== publicLines) return -Infinity;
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
  const g = view.g;
  const beliefs = opponentBeliefs(publicView, selfId);
  const danger = new Array(candidates.length).fill(0);
  if (beliefs.size === 0) return danger;
  const perPattern = g.patternPos.map((pos) => {
    const marks = lineMarks(g, pos, view.called);
    const done = completedLines(g, marks);
    return candidates.map((n) => {
      const gain = gainOf(g, pos, marks, n);
      return gain * DANGER_PER_LINE + (gain > 0 && done + gain >= g.linesToWin ? DANGER_PER_WIN : 0);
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
 * The number the bot calls on its turn. Always a legal (uncalled, 1-25, or
 * 1-36 on a 6x6 board) number while any is left; throws only when none is.
 * The board size is read from the bot's own board. `lethal` lives in
 * bot.lethal.ts; it gets `hard`'s patterned-board beliefs from here.
 */
export function chooseCall(publicView: BotView, selfId: string, level: Level, rng: Rng = Math.random, lethal?: LethalOptions): number {
  const view = toCtx(publicView, selfId);
  const candidates = uncalledNumbers(view.called, view.g.size);
  if (candidates.length === 0) throw new Error('No numbers left to call.');
  if (level === 'easy') return candidates[Math.floor(rng() * candidates.length)];
  if (level === 'lethal') {
    return chooseLethalCall(publicView, selfId, rng, lethal, { boards: view.g.patterned, beliefs: opponentBeliefs(publicView, selfId) });
  }
  // `normal` plays its own board only; `hard` plays for the team when it can see teammates' boards.
  const scores = level === 'hard' && view.mateBoards.length > 0 ? teamScores(view, candidates) : normalScores(view, candidates);
  if (level === 'hard') {
    const danger = dangerScores(publicView, selfId, candidates);
    for (let i = 0; i < scores.length; i++) scores[i] -= danger[i];
  }
  return argmaxWithTies(candidates, scores, rng);
}

/** How many lines (pattern cells, in a pattern game) a layout has given the called numbers (for sims, avoids importing the engine). */
export function linesOn(layout: readonly number[], called: Iterable<number>, pattern: WinPattern = 'classic'): number {
  const g = geometryOf(layout, pattern);
  return completedLines(g, lineMarks(g, positions(g, layout), called));
}
