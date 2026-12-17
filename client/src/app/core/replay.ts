import { BoardLine, allLines, boardSizeOfLayout, completedLines, linesToWinFor } from './game-rules';
import { CallRecord, WinPattern, YourReplay } from './models';
import { goalOf, patternProgress } from './patterns';
import { listWithIn, translate, translatePlural } from '../i18n/translate';
import { Lang } from '../i18n/types';

/**
 * "How it ended": a step-by-step replay of your own board through the calls,
 * and a short coach. Pure functions only (unit tested in replay.spec.ts).
 * Everything here comes from your own board (`yourReplay`, sent to you alone
 * once the game is over) and the public call log: never anyone else's board.
 *
 * The board is the one you ended with, on every frame. A God mode swap can
 * finish a board between two calls (the win then counts on the next call), so
 * that board can show five lines before the call that ended the game. Nothing
 * here claims five lines before that call: frames show four until then, and
 * the coach skips what the game's end would contradict.
 *
 * "Five lines" is the 5x5 rule; on a 6x6 board (36 cells) every rule here
 * reads six instead: the size comes from the board's cell count.
 */

/** Lines that win on this board: 5 on 5x5, 6 on 6x6. */
function toWinOf(layout: readonly unknown[]): number {
  return linesToWinFor(boardSizeOfLayout(layout));
}

/** One frame of the replay: the board once `callsMade` calls were made. */
export interface ReplayStep {
  /** Calls made so far, 0 (the board as the game started) to the number of calls. */
  callsMade: number;
  /** The call this step shows, or null on step 0. */
  call: CallRecord | null;
  layout: (number | null)[];
  called: number[];
  lines: BoardLine[];
  /** Lines this step finished (none on step 0). */
  newLines: BoardLine[];
  lineCount: number;
}

/**
 * Where the replay starts: 0, or the number of calls made when a game was
 * restored after a server restart (`fromCalls`): the board before that is
 * unknown, so nothing before it is replayed or coached.
 */
export function replayStart(replay: YourReplay, calls: readonly unknown[]): number {
  return Math.min(Math.max(0, Math.floor(replay.fromCalls ?? 0)), calls.length);
}

/**
 * Every frame of the replay, from before the first call to the last call. The
 * first frame is the board before any call, or after `replayStart` calls
 * (those already marked) for a game resumed after a restart. Five lines show
 * only on the last frame, and only if you `won`.
 */
export function replaySteps(replay: YourReplay, calls: readonly CallRecord[], won: boolean, pattern: WinPattern = 'classic'): ReplayStep[] {
  const steps: ReplayStep[] = [];
  const start = replayStart(replay, calls);
  const layout = [...replay.initialLayout];
  if (pattern !== 'classic') return patternSteps(layout, calls, start, won, pattern);
  const toWin = toWinOf(layout);
  let previous: BoardLine[] = [];
  for (let k = start; k <= calls.length; k++) {
    const called = calls.slice(0, k).map((c) => c.number);
    const cap = won && k === calls.length ? Infinity : toWin - 1;
    const lines = shownLines(completedLines(layout, called), previous, cap);
    const before = new Set(previous.map(lineKey));
    steps.push({
      callsMade: k,
      call: k > start ? calls[k - 1] : null,
      layout,
      called,
      lines,
      newLines: k > start ? lines.filter((l) => !before.has(lineKey(l))) : [],
      lineCount: Math.min(lines.length, toWin),
    });
    previous = lines;
  }
  return steps;
}

/**
 * A pattern game's frames: no lines (they don't count), and the count is the
 * pattern cells marked, held one short of the whole pattern until the last
 * frame of a game you won (a God mode swap can complete it between calls).
 */
function patternSteps(layout: (number | null)[], calls: readonly CallRecord[], start: number, won: boolean, pattern: WinPattern): ReplayStep[] {
  const size = boardSizeOfLayout(layout);
  const goal = goalOf(size, pattern);
  const steps: ReplayStep[] = [];
  for (let k = start; k <= calls.length; k++) {
    const called = calls.slice(0, k).map((c) => c.number);
    const cap = won && k === calls.length ? goal : goal - 1;
    steps.push({
      callsMade: k,
      call: k > start ? calls[k - 1] : null,
      layout,
      called,
      lines: [],
      newLines: [],
      lineCount: Math.min(patternProgress(layout, called, pattern, size), cap),
    });
  }
  return steps;
}

/** `all` cut to `cap` lines: the ones `shown` already first, then the rest in board order. */
function shownLines(all: BoardLine[], shown: readonly BoardLine[], cap: number): BoardLine[] {
  if (all.length <= cap) return all;
  const keep = new Set(shown.map(lineKey));
  for (const line of all) if (keep.size < cap) keep.add(lineKey(line));
  return all.filter((line) => keep.has(lineKey(line)));
}

function lineKey(line: BoardLine): string {
  return line.cells.join(',');
}

function lineCount(layout: readonly (number | null)[], called: readonly number[]): number {
  return completedLines(layout, called).length;
}

export interface CoachInput {
  replay: YourReplay;
  calls: readonly CallRecord[];
  meId: string;
  /** You are one of the winners. */
  iWon: boolean;
  /** Language of the tips; English when missing. */
  lang?: Lang;
}

/** A call of yours that finished no line while another number would have. */
export interface MissedLine {
  /** 1-based call number. */
  callNo: number;
  called: number;
  auto: boolean;
  /** The best number you could have called instead (most lines, then the lowest). */
  better: number;
  /** Lines that number would have finished. */
  lines: number;
}

/**
 * Your calls that finished no line while some other number on your board
 * would have, in call order. An auto-call counts too: it was your turn. A
 * call made when the board already shows five lines is never judged: the
 * game ended on the first call that saw five, so there was nothing to miss.
 */
export function missedLines(input: CoachInput): MissedLine[] {
  const missed: MissedLine[] = [];
  const start = replayStart(input.replay, input.calls);
  const layout = input.replay.initialLayout;
  const toWin = toWinOf(layout);
  input.calls.forEach((call, i) => {
    if (call.byUserId !== input.meId || i < start) return;
    const before = input.calls.slice(0, i).map((c) => c.number);
    const base = lineCount(layout, before);
    if (base >= toWin) return;
    if (lineCount(layout, [...before, call.number]) > base) return;
    const calledSet = new Set(before);
    let best: { n: number; gain: number } | null = null;
    for (const n of layout) {
      if (n === null || calledSet.has(n) || n === call.number) continue;
      const gain = lineCount(layout, [...before, n]) - base;
      if (gain > 0 && (!best || gain > best.gain || (gain === best.gain && n < best.n))) best = { n, gain };
    }
    if (best) missed.push({ callNo: i + 1, called: call.number, auto: call.auto, better: best.n, lines: best.gain });
  });
  return missed;
}

/** Where you stood at the end, when you didn't win: your lines, and what your nearest next line still needed. */
export interface Shortfall {
  lines: number;
  /** The call that gave you your last line (0 with no lines). */
  reachedOnCall: number;
  /**
   * Uncalled numbers of your nearest unfinished line, lowest first; or, when
   * several lines each lacked a single number, those numbers (`anyOf`).
   */
  needed: number[];
  /** Any one of `needed` would have done (several lines each one number short). */
  anyOf: boolean;
  /** You had a turn after reaching your lines, so you could have called one of them. */
  hadTurnAfter: boolean;
}

export function shortfall(input: CoachInput): Shortfall | null {
  if (input.iWon) return null;
  const total = input.calls.length;
  const layout = input.replay.initialLayout;
  if (layout.some((n) => n === null)) return null;
  const called = input.calls.map((c) => c.number);
  const lines = lineCount(layout, called);
  if (lines >= toWinOf(layout)) return null;
  // Before the replay's start the board is unknown: lines already there count from it.
  const start = replayStart(input.replay, input.calls);
  let reachedOnCall = lines > 0 ? start : 0;
  for (let k = total; k > start; k--) {
    if (lineCount(layout, called.slice(0, k - 1)) < lines) {
      reachedOnCall = k;
      break;
    }
  }
  const calledSet = new Set(called);
  const open = allLines(boardSizeOfLayout(layout))
    .map((line) => line.cells.map((i) => layout[i] as number).filter((n) => !calledSet.has(n)).sort((a, b) => a - b))
    .filter((o) => o.length > 0);
  if (!open.length) return null;
  const fewest = Math.min(...open.map((o) => o.length));
  const nearest = open.filter((o) => o.length === fewest);
  const anyOf = fewest === 1 && nearest.length > 1;
  const needed = anyOf
    ? [...new Set(nearest.map((o) => o[0]))].sort((a, b) => a - b)
    : nearest.sort((a, b) => a[0] - b[0] || a.join().localeCompare(b.join()))[0];
  const hadTurnAfter = input.calls.some((c, i) => i + 1 > reachedOnCall && c.byUserId === input.meId);
  return { lines, reachedOnCall, needed, anyOf: anyOf && needed.length > 1, hadTurnAfter };
}

/**
 * Every way to pick the winning lines, as the cells they cover: 5 of the 12
 * on 5x5 (792), 6 of the 14 on 6x6 (3003). Worked out once per size.
 */
const WIN_LINE_SETS = new Map<number, number[][]>();
function winLineSets(size: 5 | 6): number[][] {
  const cached = WIN_LINE_SETS.get(size);
  if (cached) return cached;
  const lineCells = allLines(size).map((l) => l.cells);
  const toWin = linesToWinFor(size);
  const sets: number[][] = [];
  const pick = (start: number, chosen: number[]) => {
    if (chosen.length === toWin) {
      sets.push([...new Set(chosen.flatMap((l) => lineCells[l]))]);
      return;
    }
    for (let l = start; l < lineCells.length; l++) pick(l + 1, [...chosen, l]);
  };
  pick(0, []);
  WIN_LINE_SETS.set(size, sets);
  return sets;
}

/**
 * The fewest calls this game could have taken you to five lines, had you
 * picked your own numbers best and everyone else called exactly what they
 * did: the first call k where some five lines of your board need no more of
 * your own numbers than the turns you had in the first k calls. Null if even
 * that would not have finished within this game's calls, and null for a board
 * that shows five lines before the last call (the game ended later than that,
 * so any "fastest" would contradict it).
 */
export function fastestFinish(input: CoachInput): number | null {
  // A replay that starts mid-game has no starting board to work from.
  if (replayStart(input.replay, input.calls) > 0) return null;
  const layout = input.replay.initialLayout;
  if ((layout.length !== 25 && layout.length !== 36) || layout.some((n) => n === null)) return null;
  const beforeLast = input.calls.slice(0, -1).map((c) => c.number);
  if (input.calls.length && lineCount(layout, beforeLast) >= toWinOf(layout)) return null;
  const winSets = winLineSets(boardSizeOfLayout(layout));
  const theirs = new Set<number>();
  let myTurns = 0;
  for (let k = 1; k <= input.calls.length; k++) {
    const call = input.calls[k - 1];
    if (call.byUserId === input.meId) myTurns++;
    else theirs.add(call.number);
    for (const cells of winSets) {
      let need = 0;
      for (const c of cells) if (!theirs.has(layout[c] as number)) need++;
      if (need <= myTurns) return k;
    }
  }
  return null;
}

/**
 * The call on which you got your fifth line, or null: the last call, when you
 * won with five lines (the game ends on the first call that sees five). Never
 * earlier, even where the board shows five lines sooner.
 */
function finishedOnCall(input: CoachInput): number | null {
  if (!input.iWon || !input.calls.length) return null;
  const called = input.calls.map((c) => c.number);
  return lineCount(input.replay.initialLayout, called) >= toWinOf(input.replay.initialLayout) ? input.calls.length : null;
}

const LINE_WORD_KEYS = ['coach.w0', 'coach.w1', 'coach.w2', 'coach.w3', 'coach.w4', 'coach.w5', 'coach.w6'] as const;

/** "17", "9 and 17", "4, 9 and 17" (or "or") */
function listNumbers(lang: Lang, ns: number[], word: 'and' | 'or' = 'and'): string {
  return listWithIn(lang, ns.map(String), word);
}

/**
 * Up to three short tips from your own game, most useful first:
 * a clean win gets "Nice game", then the best call you missed, what your
 * last line needed, and the fastest finish your board allowed.
 */
export function coachTips(input: CoachInput): string[] {
  const tips: string[] = [];
  const lang = input.lang ?? 'en';
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate(lang, key, params);
  const missed = missedLines(input);
  const fastest = fastestFinish(input);
  const finished = finishedOnCall(input);

  if (input.iWon && missed.length === 0) {
    tips.push(
      fastest !== null && finished !== null && fastest >= finished
        ? t('coach.nice1')
        : t('coach.nice2'),
    );
  }

  if (missed.length) {
    // The miss that cost the most; the earliest of those.
    const worst = missed.reduce((a, b) => (b.lines > a.lines ? b : a));
    const what = t(LINE_WORD_KEYS[Math.min(worst.lines, 6)] ?? 'coach.w1');
    const params = { call: worst.callNo, called: worst.called, better: worst.better, what };
    tips.push(t(worst.auto ? 'coach.missAuto' : 'coach.miss', params));
  }

  const short = shortfall(input);
  if (short) {
    const numbers = short.anyOf ? t('coach.oneOf', { list: listNumbers(lang, short.needed, 'or') }) : listNumbers(lang, short.needed);
    // Only a line one number short gets "never called": a longer one simply wasn't reached.
    let never = '';
    if (short.anyOf) never = t(short.hadTurnAfter ? 'coach.noneYou' : 'coach.none');
    else if (short.needed.length === 1) never = t(short.hadTurnAfter ? 'coach.neverYou' : 'coach.never');
    if (short.lines === 0) {
      tips.push(t('coach.noLine', { numbers }));
    } else {
      const last = short.lines === toWinOf(input.replay.initialLayout) - 1;
      tips.push(
        translatePlural(lang, last ? 'coach.hadLast' : 'coach.hadNext', short.lines, { call: short.reachedOnCall, numbers, never }),
      );
    }
  }

  const took = finished ?? input.calls.length;
  if (fastest !== null && fastest < took) {
    const yours = finished !== null ? ` ${t('coach.took', { n: finished })}` : '';
    tips.push(t('coach.fastest', { n: fastest, yours }));
  }

  return tips.slice(0, 3);
}
