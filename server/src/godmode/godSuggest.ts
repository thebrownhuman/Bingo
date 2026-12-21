/**
 * All-seeing call suggestions for a God mode holder (see godMode.ts).
 *
 * Unlike the bots, this reads every player's board: it is the prank's other
 * half. The result that leaves the server is only numbers: the number to
 * call (`best`), numbers not to call (`avoid`), the holder's win chance
 * when it is known well, and a swap of two of the holder's own cells; never
 * any other player's layout or per-player detail.
 *
 * The suggestion comes from the search in godSearch.ts, run on worker
 * threads (godSuggestPool.ts) by `suggestionFor` at the end of this file.
 * `computeSuggestion` below is the first engine, kept as the fallback when
 * a search fails or times out. It picks, for each uncalled number `n`:
 *  1. Immediate result with every board known. A number that wins for the
 *     holder alone beats everything; one that wins for the holder and someone
 *     else (a co-win, which still counts as a win) comes next; one that hands
 *     another player the win without the holder is the worst possible call.
 *  2. A static score: the holder's board potential after `n` (lines done,
 *     then progress on unfinished lines, near-complete ones weighted most)
 *     minus the strongest opponent's potential (and a little of the rest).
 *  3. A one-round lookahead for the best few by static score: the holder
 *     calls `n`, then every other player still in the game calls once in turn
 *     order. Bots are modelled with their own level's `chooseCall` on their
 *     public view, exactly what their seat would see; humans with a greedy
 *     pick on their own board. A win inside the round decides the value;
 *     otherwise the position at the holder's next turn is scored, with a big
 *     bonus when the holder will have a winning call waiting.
 *
 * `avoid` lists, most harmful first: every number that would hand another
 * player the win (all of them), then numbers that complete a line for
 * someone else and none for the holder, up to AVOID_CAP in total. `best` is
 * never in `avoid`, even when every number left is bad.
 *
 * Cost: the lookahead stops after LOOKAHEAD_CANDIDATES numbers or
 * TIME_BUDGET_MS, whichever comes first, and the budget is checked before
 * every modelled call inside a round too. Any bot level other than easy and
 * normal is modelled as hard, so a slower level never slows suggestions.
 * Off the holder's turn nothing is computed (`suggestionFor` returns an empty
 * suggestion); results are cached per room, so a push that changes nothing
 * (same calls, turn, boards) costs one key build.
 *
 * Both board sizes go to the search (its cell sets are two words, so a
 * 6x6 board gets the win chance and swap plans too). This engine reads the
 * size from the holder's board.
 *
 * Swap plans (with the swap switch on too) are sized to what the holder can
 * make before the next call (`swapMaxFor`): on the holder's turn, what the
 * swap rate limit and the turn limit allow; off the turn, what the rate
 * limit lets through at once (at most SWAP_BURST). Off the turn that is all
 * that comes out: no number (the holder cannot call), only a plan that
 * completes the board (it wins on the next call, whoever makes it) or a
 * staging step (`stageStep` in godSearch.ts), worked out on the spot.
 *
 * Teams: the holder's teammates are on the holder's side. A number that
 * finishes a teammate's board is a win for the holder (alone, or a co-win
 * if the other team finishes on it too), only the other team's boards count
 * as threats, and the potential of the side is its best board's. Both
 * engines get each seat's `teammate` flag from `seatsOf`.
 */
import { GRID_SIZE, NUMBERS_MIN, boardSizeOfCells, boardSpec } from '../game/board.util';
import { isPatternGame, patternOf, winRule } from '../game/win.pattern';
import type { WinPattern } from '../types';
import { BotView, CallEntry, Level, chooseCall, seededRng } from '../bot/bot.strategy';
import type { BotLevel, PartyState } from '../types';
import { BASE_TURN_SECONDS, turnSecondsOf } from '../party/room.settings';
import { BUDGET_MS, SearchInput, SearchResult, decisive } from './godSearch';
import { SearchPool, SearchRunner, StaleJob } from './godSuggestPool';
import { SWAP_BURST, SWAP_PER_SEC, swapLimiter } from './swapLimit';

export interface Suggestion {
  /** The number to call next, or null when none is left (or swaps alone win). */
  best: number | null;
  /** Numbers not to call, most harmful first. Never contains `best`. */
  avoid: number[];
  /** The holder's chance to win after calling `best`, 0-100, when known well enough to show. */
  winPercent?: number;
  /** How many points `winPercent` beats the next best number's by (with `winPercent` only). */
  gainPercent?: number;
  /**
   * Two of the holder's own cells (0-24, or 0-35 on 6x6) to swap first, how
   * many swaps the plan takes in all (this one included), and whether the
   * plan wins (the board completes, or the call after it wins) or only
   * lines the board up for a later win (staging, see godSearch.ts).
   */
  swap?: { a: number; b: number; left: number; wins: boolean };
}

/** One player still in the game, as the suggester sees them: board and all. */
export interface SuggestSeat {
  userId: string;
  layout: readonly (number | null)[];
  /** Bot level for a bot seat, null for a person. */
  bot: BotLevel | null;
  /** On the holder's team, in a teams game. */
  teammate?: boolean;
}

export interface SuggestInput {
  holderId: string;
  /** Players still in the game, in turn order (the holder among them). */
  seats: readonly SuggestSeat[];
  /** The call log so far, in order (its numbers are the called numbers). */
  calls: readonly CallEntry[];
  /** The room's winning pattern; missing means Classic. */
  pattern?: WinPattern;
}

export const LOOKAHEAD_CANDIDATES = 8;
export const TIME_BUDGET_MS = 15;
export const AVOID_CAP = 6;

/** One board size's lines, as the simple engine uses them. */
interface Geo {
  size: number;
  max: number;
  linesToWin: number;
  lineCount: number;
  /** Cells per line: `size` in Classic, 1 for a pattern's single-cell lines (see game/win.pattern.ts). */
  lineLen: Int8Array;
  cellLines: readonly (readonly number[])[];
}

const GEOS = new Map<string, Geo>();

function geoFor(size: 5 | 6, pattern: WinPattern = 'classic'): Geo {
  const key = `${size}:${pattern}`;
  let g = GEOS.get(key);
  if (!g) {
    const spec = boardSpec(size);
    const rule = winRule(size, pattern);
    const lines = rule.lines;
    const cellLines = Array.from({ length: spec.cells }, (_, cell) => lines.map((line, i) => (line.includes(cell) ? i : -1)).filter((i) => i >= 0));
    g = { size, max: spec.max, linesToWin: rule.need, lineCount: lines.length, lineLen: Int8Array.from(lines.map((l) => l.length)), cellLines };
    GEOS.set(key, g);
  }
  return g;
}

const SOLO_WIN = 1e12;
const CO_WIN = 1e11;
const HANDS_WIN = -1e12;
const ROUND_SOLO_WIN = 1e10;
const ROUND_CO_WIN = 5e9;
const ROUND_LOSS = -1e10;
const WIN_WAITING = 1e9;
const CO_WIN_WAITING = 5e8;

const LINE_POTENTIAL = 1_000;
/** A line reaching k marks is worth PROGRESS[k]: near-complete lines dominate (k = 5 only on 6x6). */
const PROGRESS = [0, 1, 3, 9, 27, 81];
/** One line short of a win, with a line one call from complete. */
const ONE_CALL_FROM_WIN = 5_000;
const STRONGEST_OPPONENT_WEIGHT = 0.8;
const OTHER_OPPONENTS_WEIGHT = 0.2;

interface Board {
  g: Geo;
  userId: string;
  /** The holder or one of the holder's teammates. */
  ally: boolean;
  bot: BotLevel | null;
  layout: readonly (number | null)[];
  /** number -> cell, -1 when absent. */
  pos: Int8Array;
  marks: Int8Array;
  done: number;
}

function makeBoard(g: Geo, seat: SuggestSeat, called: readonly number[], ally: boolean): Board {
  const pos = new Int8Array(g.max + 1).fill(-1);
  seat.layout.forEach((n, cell) => {
    if (n !== null && n >= NUMBERS_MIN && n <= g.max && cell < g.cellLines.length) pos[n] = cell;
  });
  const marks = new Int8Array(g.lineCount);
  for (const n of called) {
    const cell = pos[n];
    if (cell >= 0) for (const l of g.cellLines[cell]) marks[l]++;
  }
  let done = 0;
  for (let l = 0; l < g.lineCount; l++) if (marks[l] === g.lineLen[l]) done++;
  return { g, userId: seat.userId, ally, bot: seat.bot, layout: seat.layout, pos, marks, done };
}

/** Lines `n` would complete on this board. */
function gainOf(board: Board, n: number): number {
  const cell = board.pos[n];
  if (cell < 0) return 0;
  let gain = 0;
  for (const l of board.g.cellLines[cell]) if (board.marks[l] === board.g.lineLen[l] - 1) gain++;
  return gain;
}

function wins(board: Board, n: number): boolean {
  return board.done + gainOf(board, n) >= board.g.linesToWin;
}

/** Marks `n` on the board in place; `unmark` undoes it. */
function mark(board: Board, n: number): void {
  const cell = board.pos[n];
  if (cell < 0) return;
  for (const l of board.g.cellLines[cell]) if (++board.marks[l] === board.g.lineLen[l]) board.done++;
}

function unmark(board: Board, n: number): void {
  const cell = board.pos[n];
  if (cell < 0) return;
  for (const l of board.g.cellLines[cell]) if (board.marks[l]-- === board.g.lineLen[l]) board.done--;
}

/** How close a board is to winning, as one number. */
function potential(board: Board): number {
  const { lineLen, lineCount, linesToWin } = board.g;
  let value = board.done * LINE_POTENTIAL;
  let oneShortLine = false;
  for (let l = 0; l < lineCount; l++) {
    const m = board.marks[l];
    if (m < lineLen[l]) value += PROGRESS[m];
    if (m === lineLen[l] - 1) oneShortLine = true;
  }
  if (board.done === linesToWin - 1 && oneShortLine) value += ONE_CALL_FROM_WIN;
  return value;
}

/** The holder's side's potential (its best board's) against the field's: the strongest opponent counts most. */
function positionValue(team: readonly Board[], opponents: readonly Board[]): number {
  let strongest = 0;
  let total = 0;
  for (const o of opponents) {
    const p = potential(o);
    total += p;
    if (p > strongest) strongest = p;
  }
  const others = opponents.length > 1 ? (total - strongest) / (opponents.length - 1) : 0;
  let mine = -Infinity;
  for (const b of team) mine = Math.max(mine, potential(b));
  return mine - STRONGEST_OPPONENT_WEIGHT * strongest - OTHER_OPPONENTS_WEIGHT * others;
}

/** A person's likely call: the best number for their own board (a win, then lines, then progress), lowest on ties. */
function greedyCall(board: Board, uncalled: readonly number[]): number {
  let best = uncalled[0];
  let bestScore = -Infinity;
  for (const n of uncalled) {
    const gain = gainOf(board, n);
    let score = (board.done + gain >= board.g.linesToWin ? 1e6 : 0) + gain * 1_000;
    const cell = board.pos[n];
    if (cell >= 0) for (const l of board.g.cellLines[cell]) if (board.marks[l] < board.g.lineLen[l] - 1) score += PROGRESS[board.marks[l] + 1];
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best;
}

interface Sim {
  boards: Board[];
  holder: Board;
  /** The holder and the holder's teammates. */
  team: Board[];
  opponents: Board[];
  called: number[];
  calledSet: Uint8Array;
  calls: CallEntry[];
  rngSeed: number;
}

function uncalledOf(sim: Sim): number[] {
  const out: number[] = [];
  for (let n = NUMBERS_MIN; n <= sim.holder.g.max; n++) if (!sim.calledSet[n]) out.push(n);
  return out;
}

function push(sim: Sim, n: number, byUserId: string): void {
  for (const b of sim.boards) mark(b, n);
  sim.called.push(n);
  sim.calledSet[n] = 1;
  sim.calls.push({ number: n, byUserId, auto: false });
}

function pop(sim: Sim): void {
  const n = sim.called.pop()!;
  sim.calls.pop();
  sim.calledSet[n] = 0;
  for (const b of sim.boards) unmark(b, n);
}

/** What `board`'s player calls next in the simulation. */
function modelCall(sim: Sim, board: Board, uncalled: readonly number[]): number {
  if (board.bot === null) return greedyCall(board, uncalled);
  // Any slower level a bot may have is modelled as hard: suggestions stay fast.
  const level: Level = board.bot === 'easy' || board.bot === 'normal' ? board.bot : 'hard';
  const view: BotView = {
    yourLayout: board.layout,
    calledNumbers: sim.called,
    calls: sim.calls,
    players: sim.boards.map((b) => ({ userId: b.userId, linesCompleted: b.done, quit: false, team: teamOf(sim, b) })),
    ...(teamOf(sim, board) ? { yourTeammates: sim.boards.filter((b) => b !== board && teamOf(sim, b) === teamOf(sim, board)).map((b) => ({ userId: b.userId, layout: b.layout })) } : {}),
  };
  try {
    return chooseCall(view, board.userId, level, seededRng(sim.rngSeed + sim.called.length));
  } catch {
    return greedyCall(board, uncalled);
  }
}

/**
 * Each board's side, as the bots' view names it, in a teams game ('red' for
 * the holder's side, 'blue' for the others), or null outside teams. The
 * names are the simulation's own: only "same side or not" matters.
 */
function teamOf(sim: Sim, board: Board): 'red' | 'blue' | null {
  if (sim.team.length === 1) return null;
  return board.ally ? 'red' : 'blue';
}

/** Winners among all boards right now: 'solo' (the holder's side alone), 'co', 'loss' (others only) or null. */
function outcome(sim: Sim): 'solo' | 'co' | 'loss' | null {
  const toWin = sim.holder.g.linesToWin;
  const holderWon = sim.team.some((b) => b.done >= toWin);
  const otherWon = sim.opponents.some((o) => o.done >= toWin);
  if (holderWon) return otherWon ? 'co' : 'solo';
  return otherWon ? 'loss' : null;
}

interface Lookahead {
  value: number;
  /** False when the time budget ran out before everyone had called. */
  complete: boolean;
}

/**
 * The holder calls `n` (already pushed); everyone else calls once in turn
 * order; score the result. When `outOfTime` says so before a call, the round
 * stops there and the position reached is scored.
 */
function lookahead(sim: Sim, order: readonly Board[], outOfTime: () => boolean): Lookahead {
  let pushed = 0;
  let value: number | null = null;
  let complete = true;
  for (const board of order) {
    if (outOfTime()) {
      complete = false;
      break;
    }
    const uncalled = uncalledOf(sim);
    if (uncalled.length === 0) break;
    push(sim, modelCall(sim, board, uncalled), board.userId);
    pushed++;
    const result = outcome(sim);
    if (result === 'solo') value = ROUND_SOLO_WIN;
    else if (result === 'co') value = ROUND_CO_WIN;
    else if (result === 'loss') value = ROUND_LOSS;
    if (value !== null) break;
  }
  if (value === null) {
    value = positionValue(sim.team, sim.opponents);
    let waiting = 0;
    for (const m of uncalledOf(sim)) {
      if (!sim.team.some((b) => wins(b, m))) continue;
      const shared = sim.opponents.some((o) => wins(o, m));
      waiting = Math.max(waiting, shared ? CO_WIN_WAITING : WIN_WAITING);
      if (waiting === WIN_WAITING) break;
    }
    value += waiting;
  }
  for (let i = 0; i < pushed; i++) pop(sim);
  return { value, complete };
}

/** The suggestion for a position. Pure; `now` is injectable for the time budget. */
export function computeSuggestion(input: SuggestInput, now: () => number = () => performance.now()): Suggestion {
  const startedAt = now();
  const called = input.calls.map((c) => c.number);
  const holderIndex = input.seats.findIndex((s) => s.userId === input.holderId);
  if (holderIndex < 0) return { best: null, avoid: [] };
  // Everyone plays the room's size: the holder's board says which.
  const g = geoFor(boardSizeOfCells(input.seats[holderIndex].layout.length) ?? GRID_SIZE, input.pattern);
  const boards = input.seats.map((s, i) => makeBoard(g, s, called, i === holderIndex || s.teammate === true));
  const holder = boards[holderIndex];
  const team = boards.filter((b) => b.ally);
  const opponents = boards.filter((b) => !b.ally);
  // The players after the holder, in the order they call.
  const order = [...boards.slice(holderIndex + 1), ...boards.slice(0, holderIndex)];
  const calledSet = new Uint8Array(g.max + 1);
  for (const n of called) calledSet[n] = 1;
  const sim: Sim = { boards, holder, team, opponents, called: [...called], calledSet, calls: input.calls.map((c) => ({ ...c })), rngSeed: called.length * 7919 + 1 };

  const candidates = uncalledOf(sim);
  if (candidates.length === 0) return { best: null, avoid: [] };

  interface Scored {
    n: number;
    score: number;
    handsWin: boolean;
    linesGiven: number;
    holderGain: number;
  }
  const scored: Scored[] = candidates.map((n) => {
    const holderGain = gainOf(holder, n);
    const holderWins = team.some((b) => wins(b, n));
    let linesGiven = 0;
    let otherWins = false;
    for (const o of opponents) {
      linesGiven += gainOf(o, n);
      if (wins(o, n)) otherWins = true;
    }
    let score: number;
    if (holderWins) score = otherWins ? CO_WIN : SOLO_WIN;
    else if (otherWins) score = HANDS_WIN;
    else {
      push(sim, n, holder.userId);
      score = positionValue(team, opponents);
      pop(sim);
    }
    return { n, score, handsWin: otherWins && !holderWins, linesGiven, holderGain };
  });

  const decisive = scored.filter((s) => s.score >= CO_WIN);
  let best: number;
  if (decisive.length > 0) {
    // A solo win over a co-win; between equal wins, the one completing more lines.
    best = decisive.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.holderGain > a.holderGain) ? b : a)).n;
  } else {
    const open = scored.filter((s) => !s.handsWin).sort((a, b) => b.score - a.score || a.n - b.n);
    if (open.length === 0) {
      // Every number left hands someone the win: pick the one that helps others least.
      best = [...scored].sort((a, b) => a.linesGiven - b.linesGiven || b.holderGain - a.holderGain || a.n - b.n)[0].n;
    } else {
      best = open[0].n;
      let bestValue = -Infinity;
      const outOfTime = () => now() - startedAt > TIME_BUDGET_MS;
      for (let i = 0; i < Math.min(open.length, LOOKAHEAD_CANDIDATES); i++) {
        if (i > 0 && outOfTime()) break;
        push(sim, open[i].n, holder.userId);
        const { value, complete } = lookahead(sim, order, outOfTime);
        pop(sim);
        // A round cut short is not comparable with full ones: keep what was found.
        if (!complete && i > 0) break;
        if (value > bestValue) {
          bestValue = value;
          best = open[i].n;
        }
      }
    }
  }

  const handing = scored.filter((s) => s.handsWin && s.n !== best).sort((a, b) => b.linesGiven - a.linesGiven || a.n - b.n);
  const feeding = scored
    .filter((s) => !s.handsWin && s.n !== best && s.linesGiven > 0 && s.holderGain === 0)
    .sort((a, b) => b.linesGiven - a.linesGiven || a.n - b.n);
  const avoid = [...handing.map((s) => s.n), ...feeding.slice(0, Math.max(0, AVOID_CAP - handing.length)).map((s) => s.n)];
  return { best, avoid };
}

// ---------------------------------------------------------------------------
// Per-room cache and the search workers
// ---------------------------------------------------------------------------

/**
 * Searches run on worker threads (godSuggestPool.ts) with this budget; the
 * exact endgame is bounded by its state cap instead. Tests swap the runner.
 */
let runner: SearchRunner | null = null;
let pool: SearchPool | null = null;
function currentRunner(): SearchRunner {
  return runner ?? workerPool().run;
}

/** The shared worker pool (God mode searches and fair hints), started on first use. */
export function workerPool(): SearchPool {
  pool ??= new SearchPool();
  return pool;
}

/** Replaces the search runner (tests); null goes back to the worker pool. */
export function setSearchRunner(next: SearchRunner | null): void {
  runner = next;
}

/** Stops the search workers (graceful shutdown, tests). The next search starts new ones. */
export function closeSearchWorkers(): void {
  pool?.close();
  pool = null;
}

type ReadyListener = (party: PartyState, holderId: string) => void;
let onReady: ReadyListener = () => undefined;

/**
 * Called when a search finishes for a position that is still current, so
 * the holder's own state can be sent again with the suggestion in it
 * (socket.ts sends it to the holder's sockets only).
 */
export function setSuggestionReadyListener(listener: ReadyListener | null): void {
  onReady = listener ?? (() => undefined);
}

interface CacheEntry {
  key: string;
  /** Null while the search runs. */
  value: Suggestion | null;
}

/** Per room, per holder. Keyed on the party object, so a closed room's entries go with it. */
const cache = new WeakMap<PartyState, Map<string, CacheEntry>>();
/** Searches in flight, for `settleSuggestions`. */
const inFlight = new Set<Promise<void>>();

/** Resolves once every search started so far has finished and been cached (tests). */
export async function settleSuggestions(): Promise<void> {
  while (inFlight.size > 0) await Promise.all([...inFlight]);
}

const EMPTY: Suggestion = { best: null, avoid: [] };

/** Seconds a holder needs per swap with the one-tap button (two taps by hand). */
export const SWAP_TAP_SECONDS = 0.5;
/** Of the turn limit, kept back for the call after the swaps (and the round trip). */
export const TURN_MARGIN_SECONDS = 3;
/** Off the turn, swaps must go through at once: the rate limit's tokens now plus this much refill. */
export const OFF_TURN_WINDOW_SECONDS = 0.5;

/**
 * The most swaps a plan may take now. On the holder's turn: as many as the
 * rate limit (`tokens` now, then SWAP_PER_SEC) and the holder's own pace
 * (SWAP_TAP_SECONDS each) fit in the turn limit, less a margin for the
 * call. Off the turn: the next call can come any moment, so only what the
 * rate limit lets through at once, never more than SWAP_BURST.
 */
export function swapMaxFor(onTurn: boolean, tokens: number, turnSeconds: number): number {
  if (!onTurn) return Math.max(0, Math.min(SWAP_BURST, Math.floor(tokens + SWAP_PER_SEC * OFF_TURN_WINDOW_SECONDS)));
  const t = Math.max(0, turnSeconds - TURN_MARGIN_SECONDS);
  return Math.max(0, Math.min(Math.floor(tokens + SWAP_PER_SEC * t), Math.floor(t / SWAP_TAP_SECONDS)));
}

/** Players still in the game, in turn order. */
function seatsOf(party: PartyState, holderId: string): SuggestSeat[] {
  const seats: SuggestSeat[] = [];
  const holderTeam = party.teams === true ? party.players.get(holderId)?.team : undefined;
  for (const id of party.turnOrder) {
    const p = party.players.get(id);
    if (!p || p.quit) continue;
    const teammate = holderTeam !== undefined && p.userId !== holderId && p.team === holderTeam;
    seats.push({ userId: p.userId, layout: p.layout, bot: p.bot ? p.bot.level : null, ...(teammate ? { teammate } : {}) });
  }
  return seats;
}

/**
 * Everything the suggestion depends on: the called numbers (not just how many:
 * the party object lives on into the next game), the turn, every board still
 * in play, and whether swap tips are wanted.
 */
function keyOf(party: PartyState, holderId: string, seats: readonly SuggestSeat[], swaps: boolean): string {
  let key = `${holderId}|${swaps ? 's' : '-'}|${patternOf(party.settings)}|${party.calls.map((c) => c.number).join(',')}|${party.currentTurnIndex}`;
  for (const s of seats) key += `|${s.userId}${s.teammate ? '+' : ''}:${s.layout.join(',')}`;
  return key;
}

function searchInputOf(holderId: string, seats: readonly SuggestSeat[], party: PartyState, swaps: boolean, swapMax: number, onTurn = true): SearchInput {
  const input: SearchInput = {
    holderId,
    seats: seats.map((s) => ({ userId: s.userId, layout: s.layout, model: s.bot ?? 'human', ...(s.teammate ? { teammate: true } : {}) })),
    calls: party.calls.map((c) => ({ number: c.number, byUserId: c.byUserId, auto: c.auto })),
    swaps,
    ...(isPatternGame(party.settings) ? { pattern: patternOf(party.settings) } : {}),
  };
  if (swaps) Object.assign(input, { swapMax, stage: true });
  if (!onTurn) Object.assign(input, { onTurn: false, toCall: party.turnOrder[party.currentTurnIndex] });
  return input;
}

/** What leaves the server: numbers, percentages, and two of the holder's own cells. */
export function toSuggestion(r: SearchResult): Suggestion {
  const out: Suggestion = { best: r.best, avoid: [...r.avoid] };
  if (r.winChance !== null) out.winPercent = Math.round(r.winChance * 100);
  if (r.winChance !== null && r.gain !== null && r.gain !== undefined) out.gainPercent = Math.round(r.gain * 100);
  if (r.swap) out.swap = { a: r.swap.a, b: r.swap.b, left: r.swap.left, wins: r.swap.wins === true };
  return out;
}

function copy(s: Suggestion): Suggestion {
  return { ...s, avoid: [...s.avoid], ...(s.swap ? { swap: { ...s.swap } } : {}) };
}

/** The swaps a plan may take for this holder now (see `swapMaxFor`). */
function swapMaxNow(party: PartyState, holderId: string, onTurn: boolean): number {
  return swapMaxFor(onTurn, swapLimiter.available(holderId), party.settings ? turnSecondsOf(party.settings) : BASE_TURN_SECONDS);
}

/**
 * The holder's suggestion for this game. Off the holder's turn it is empty
 * and nothing is computed: the switch still reads as on, and the work waits
 * for the turn that can use it.
 *
 * On the turn: a win (or a swap plan, with swaps on) is found at once, here.
 * Anything else is searched on a worker; meanwhile the suggestion is empty,
 * and when the answer comes the ready listener sends the holder a fresh
 * state, served from the cache. A search that fails or times out falls back
 * to the old engine (`computeSuggestion`, ~15 ms at most) on this thread.
 * A position that moved on before its answer came is dropped.
 */
export function suggestionFor(party: PartyState, holderId: string): Suggestion {
  const swaps = party.players.get(holderId)?.godModeOn === true;
  if (party.turnOrder[party.currentTurnIndex] !== holderId) {
    // A search still running for the holder's last turn is of no use now.
    cache.get(party)?.delete(holderId);
    if (!swaps) return copy(EMPTY);
    // Off the turn: only a swap step that fits before the next call, worked out here (no search).
    const seats = seatsOf(party, holderId);
    const r = decisive(searchInputOf(holderId, seats, party, swaps, swapMaxNow(party, holderId, false), false));
    return r?.swap ? { best: null, avoid: [], swap: { a: r.swap.a, b: r.swap.b, left: r.swap.left, wins: r.swap.wins } } : copy(EMPTY);
  }
  const seats = seatsOf(party, holderId);
  const swapMax = swaps ? swapMaxNow(party, holderId, true) : 0;
  const key = `${keyOf(party, holderId, seats, swaps)}|${swapMax}`;
  let perRoom = cache.get(party);
  if (!perRoom) {
    perRoom = new Map();
    cache.set(party, perRoom);
  }
  const room = perRoom;
  const hit = room.get(holderId);
  if (hit && hit.key === key) return copy(hit.value ?? EMPTY);

  const input = searchInputOf(holderId, seats, party, swaps, swapMax);
  const instant = decisive(input);
  if (instant) {
    const value = toSuggestion(instant);
    room.set(holderId, { key, value });
    return copy(value);
  }

  const entry: CacheEntry = { key, value: null };
  room.set(holderId, entry);
  const current = () => room.get(holderId) === entry;
  let job: Promise<void>;
  try {
    job = currentRunner()(input, { budgetMs: BUDGET_MS }, () => !current()).then(toSuggestion, (err) => {
      if (err instanceof StaleJob || !current()) return null;
      console.warn('[godmode] suggestion search failed, using the simple engine:', err instanceof Error ? err.message : err);
      return computeSuggestion({ holderId, seats, calls: party.calls, ...(isPatternGame(party.settings) ? { pattern: patternOf(party.settings) } : {}) });
    }).then((value) => {
      if (!value || !current()) return;
      entry.value = value;
      onReady(party, holderId);
    });
  } catch (err) {
    console.warn('[godmode] suggestion search failed, using the simple engine:', err instanceof Error ? err.message : err);
    entry.value = computeSuggestion({ holderId, seats, calls: party.calls, ...(isPatternGame(party.settings) ? { pattern: patternOf(party.settings) } : {}) });
    return copy(entry.value);
  }
  const tracked = job.catch((err) => console.error('[godmode] suggestion listener failed:', err)).finally(() => inFlight.delete(tracked));
  inFlight.add(tracked);
  return copy(EMPTY);
}
