/**
 * Fast, pure game simulation for the benchmark: no engine, no timers, no
 * I/O. Same rules as the engine: random turn order, each call marks every
 * board, 5 lines wins (6 on a 6x6 board), simultaneous winners are
 * co-winners.
 */
import { GRID_SIZE, boardSpec } from '../game/board.util';
import { goalOf } from '../game/win.pattern';
import type { BoardSize, TeamId, WinPattern } from '../types';
import type { LethalOptions } from './bot.lethal';
import { BotView, CallEntry, Level, LayoutStyle, Rng, chooseCall, chooseLayout, layoutStyleFor, linesOn, patternedBoards, shuffleWith, uncalledNumbers } from './bot.strategy';

/** Who sits in a seat: a bot level, or a scripted human-like caller. */
export type SeatKind =
  | { kind: 'bot'; level: Level; layout?: LayoutStyle }
  /** Random board, calls the lowest uncalled number (doesn't look at the board). */
  | { kind: 'lowFirst' }
  /** Random board, calls a random number. */
  | { kind: 'random' }
  /** Lazy human: types a patterned board (1..25 or 1..36 by rows, columns, snaking, reversed) and calls greedily like `normal`. */
  | { kind: 'lazy' }
  /**
   * Label-biased human: arranges a random board, then on each turn either
   * calls greedily on it like `normal` (half the time) or reaches for a low
   * number: the k-th lowest uncalled number with probability falling off
   * like e^(-k/1.5), so mostly the lowest or the next one or two.
   */
  | { kind: 'biased' };

export function seatLabel(seat: SeatKind): string {
  if (seat.kind === 'bot') return seat.level + (seat.layout === 'random' ? '(rndLayout)' : seat.layout ? `(${seat.layout})` : '');
  return seat.kind;
}

export interface SimResult {
  /** Share of the win per seat: 1 for a sole winner, 1/k for each of k co-winners, 0 otherwise. */
  score: number[];
  /** Turn order as seat indexes: order[0] called first. */
  order: number[];
  /** How many players won together (1 = sole winner). */
  winners: number;
  /** Each seat's board (for checks after the game; never shown to another seat during it). */
  layouts: number[][];
  calls: number;
}

const BIASED_GREEDY_SHARE = 0.5;
const BIASED_SPREAD = 1.5;

function layoutFor(seats: readonly SeatKind[], i: number, rng: Rng, size: BoardSize, pattern: WinPattern = 'classic'): number[] {
  const seat = seats[i];
  if (seat.kind === 'bot') {
    // Like the live bot: the default style depends only on which other seats are bots.
    const opponentIsBot = seats.filter((_, j) => j !== i).map((s) => s.kind === 'bot');
    return chooseLayout(rng, seat.layout ?? layoutStyleFor(seat.level, opponentIsBot), size, pattern);
  }
  if (seat.kind === 'lazy') {
    const patterned = patternedBoards(size);
    return [...patterned[Math.floor(rng() * patterned.length)]];
  }
  return chooseLayout(rng, 'random', size);
}

/**
 * A seat's public bot badge, as the live room shows it. Only for a bot on the
 * board its level picks live: one forced onto another style would wear a
 * badge that misdescribes its board, which can't happen in a real room.
 */
function badgeOf(seat: SeatKind): { level: Level } | null {
  return seat.kind === 'bot' && seat.layout === undefined ? { level: seat.level } : null;
}

/**
 * Same information boundary as the live bot: each seat's strategy sees only
 * its own board, the called numbers, the call log and every player's public
 * line count. Other boards stay inside this function. `pattern` plays a
 * pattern game (counts are then pattern cells marked).
 */
export function simulateGame(seats: readonly SeatKind[], rng: Rng, size: BoardSize = GRID_SIZE, pattern: WinPattern = 'classic', lethal?: LethalOptions): SimResult {
  const { max } = boardSpec(size);
  const linesToWin = goalOf(size, pattern);
  const settings = pattern === 'classic' ? {} : { settings: { pattern } };
  const ids = seats.map((_, i) => `p${i}`);
  const layouts = seats.map((_, i) => layoutFor(seats, i, rng, size, pattern));
  const order = shuffleWith(seats.map((_, i) => i), rng);
  const called: number[] = [];
  const calls: CallEntry[] = [];
  let turn = 0;
  while (called.length < max) {
    const seatIndex = order[turn % order.length];
    const seat = seats[seatIndex];
    let n: number;
    const greedyHuman = seat.kind === 'biased' && rng() < BIASED_GREEDY_SHARE;
    if (seat.kind === 'bot' || seat.kind === 'lazy' || greedyHuman) {
      const level: Level = seat.kind === 'bot' ? seat.level : 'normal';
      const view: BotView = {
        yourLayout: layouts[seatIndex],
        calledNumbers: called,
        calls,
        players: ids.map((userId, i) => ({ userId, linesCompleted: linesOn(layouts[i], called, pattern), quit: false, bot: badgeOf(seats[i]) })),
        ...settings,
      };
      n = chooseCall(view, ids[seatIndex], level, rng, lethal);
    } else if (seat.kind === 'lowFirst') {
      n = uncalledNumbers(called, size)[0];
    } else if (seat.kind === 'biased') {
      const left = uncalledNumbers(called, size);
      n = left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
    } else {
      const left = uncalledNumbers(called, size);
      n = left[Math.floor(rng() * left.length)];
    }
    called.push(n);
    calls.push({ number: n, byUserId: ids[seatIndex] });
    const winners = layouts.map((l, i) => (linesOn(l, called, pattern) >= linesToWin ? i : -1)).filter((i) => i >= 0);
    if (winners.length > 0) {
      const score = seats.map((_, i) => (winners.includes(i) ? 1 / winners.length : 0));
      return { score, order, winners: winners.length, calls: called.length, layouts };
    }
    turn++;
  }
  // Unreachable: with every number called every board has all its lines.
  return { score: seats.map(() => 0), order, winners: 0, calls: max, layouts };
}

export interface SeatStats {
  label: string;
  /** Mean score (win share) per game. */
  mean: number;
  /** 95% confidence half-width of the mean. */
  ci95: number;
  fair: number;
}

/**
 * Plays `games` games at this table and reports each distinct seat label's
 * average win share per seat, with a 95% CI (normal approximation on
 * per-game scores; seats with the same label are pooled per game first).
 */
export function runTable(seats: readonly SeatKind[], games: number, rng: Rng, size: BoardSize = GRID_SIZE, pattern: WinPattern = 'classic', lethal?: LethalOptions): SeatStats[] {
  const labels = [...new Set(seats.map(seatLabel))];
  const perLabel = labels.map(() => ({ sum: 0, sumSq: 0 }));
  for (let g = 0; g < games; g++) {
    const { score } = simulateGame(seats, rng, size, pattern, lethal);
    labels.forEach((label, li) => {
      const idx = seats.map((s, i) => (seatLabel(s) === label ? i : -1)).filter((i) => i >= 0);
      const v = idx.reduce((a, i) => a + score[i], 0) / idx.length;
      perLabel[li].sum += v;
      perLabel[li].sumSq += v * v;
    });
  }
  return labels.map((label, li) => {
    const mean = perLabel[li].sum / games;
    const variance = Math.max(0, perLabel[li].sumSq / games - mean * mean);
    return { label, mean, ci95: 1.96 * Math.sqrt(variance / games), fair: 1 / seats.length };
  });
}

export interface PositionStats {
  players: number;
  games: number;
  /** Win share by turn position (index 0 = first caller), with 95% CI half-widths. */
  byPosition: { mean: number; ci95: number }[];
  fair: number;
  /** Fraction of games won by more than one player together. */
  coWinRate: number;
  /** Average number of calls until someone won. */
  avgCalls: number;
}

/** Equal seats (e.g. all hard): win share by turn position, co-win rate and game length. */
export function runPositions(seat: SeatKind, players: number, games: number, rng: Rng): PositionStats {
  const seats = Array.from({ length: players }, () => seat);
  const sum = new Array(players).fill(0);
  const sumSq = new Array(players).fill(0);
  let coWins = 0;
  let totalCalls = 0;
  for (let g = 0; g < games; g++) {
    const r = simulateGame(seats, rng);
    r.order.forEach((seatIndex, position) => {
      const v = r.score[seatIndex];
      sum[position] += v;
      sumSq[position] += v * v;
    });
    if (r.winners > 1) coWins++;
    totalCalls += r.calls;
  }
  return {
    players,
    games,
    byPosition: sum.map((s, i) => {
      const mean = s / games;
      return { mean, ci95: 1.96 * Math.sqrt(Math.max(0, sumSq[i] / games - mean * mean) / games) };
    }),
    fair: 1 / players,
    coWinRate: coWins / games,
    avgCalls: totalCalls / games,
  };
}

/** One seat of a teams game in the sim: a bot level (or a person), on a team, team-aware or not. */
export interface TeamSeat {
  /** A bot level, or 'person': the label-biased human-like caller (see `biased`), on a random board. */
  level: Level | 'person';
  team: TeamId;
  /**
   * Plays as today's bot: sees teams and its teammates' boards. False plays
   * as the bots did before they were team-aware: no team labels, no
   * teammates' boards, so teammates look like opponents.
   */
  aware: boolean;
  /** This seat's lethal options, over TeamSimOptions.lethal (e.g. `badges: false`). */
  lethal?: LethalOptions;
}

export interface TeamSimOptions {
  size?: BoardSize;
  /** Blind: a seat sees only its own and its teammates' line counts. */
  blind?: boolean;
  /** Passed to the lethal bot (a cap keeps a long sim quick). */
  lethal?: LethalOptions;
  /**
   * Bots' boards: 'bot' (default) as the live bot picks them; 'random' for
   * random boards. With bots only, their 'exploit' boards all need the same
   * 16 numbers, so nearly every game is a draw on call 16 whatever they call.
   */
  layouts?: 'bot' | 'random';
  /** false: no seat shows its bot badge (lethal then models every seat as a person). Default true. */
  badges?: boolean;
  /** The winning pattern (default Classic). */
  pattern?: WinPattern;
}

export interface TeamSimResult {
  /** 1 to the winning team, 0.5 each on a draw (finishers on both teams on one call). */
  red: number;
  blue: number;
  calls: number;
}

/**
 * A teams game with the engine's rules: teams alternate in the turn order
 * (teamTurnOrder), each call marks every board, the first finisher wins for
 * the whole team, finishers on both teams on one call draw. A team-aware
 * seat's view is what the engine gives that seat (teams and teammates'
 * boards, as of the last call: no swaps here, so the boards as they are);
 * an old seat's view drops both. In Blind, the counts a seat can't see are
 * null for either kind.
 */
export function simulateTeamGame(seats: readonly TeamSeat[], rng: Rng, opts: TeamSimOptions = {}): TeamSimResult {
  const size = opts.size ?? GRID_SIZE;
  const pattern = opts.pattern ?? 'classic';
  const { max } = boardSpec(size);
  const linesToWin = goalOf(size, pattern);
  const ids = seats.map((_, i) => `p${i}`);
  const layouts = seats.map((s, i) => {
    if (s.level === 'person' || opts.layouts === 'random') return chooseLayout(rng, 'random', size);
    return chooseLayout(rng, layoutStyleFor(s.level, seats.filter((_, j) => j !== i).map((o) => o.level !== 'person')), size, pattern);
  });
  const side = (team: TeamId) => shuffleWith(seats.map((s, i) => (s.team === team ? i : -1)).filter((i) => i >= 0), rng);
  const red = side('red');
  const blue = side('blue');
  const [first, second] = red.length > blue.length ? [red, blue] : blue.length > red.length ? [blue, red] : rng() < 0.5 ? [red, blue] : [blue, red];
  const order: number[] = [];
  for (let i = 0; i < first.length || i < second.length; i++) {
    if (i < first.length) order.push(first[i]);
    if (i < second.length) order.push(second[i]);
  }
  const called: number[] = [];
  const calls: CallEntry[] = [];
  for (let turn = 0; called.length < max; turn++) {
    const me = order[turn % order.length];
    const seat = seats[me];
    const lines = layouts.map((l) => linesOn(l, called, pattern));
    const players = ids.map((userId, i) => ({
      userId,
      linesCompleted: opts.blind && seats[i].team !== seat.team ? null : lines[i],
      quit: false,
      // Public bot badges, unless the bots were put on random boards (then a badge would misdescribe them).
      bot: seats[i].level !== 'person' && opts.layouts !== 'random' && opts.badges !== false ? { level: seats[i].level as Level } : null,
      ...(seat.aware ? { team: seats[i].team } : {}),
    }));
    const view: BotView = {
      yourLayout: layouts[me],
      calledNumbers: called,
      calls,
      players,
      ...(seat.aware ? { yourTeammates: ids.map((userId, i) => ({ userId, layout: layouts[i] })).filter((_, i) => i !== me && seats[i].team === seat.team) } : {}),
      ...(pattern === 'classic' ? {} : { settings: { pattern } }),
    };
    let n: number;
    if (seat.level !== 'person') n = chooseCall(view, ids[me], seat.level, rng, { ...opts.lethal, ...seat.lethal });
    else if (rng() < BIASED_GREEDY_SHARE) n = chooseCall(view, ids[me], 'normal', rng);
    else {
      const left = uncalledNumbers(called, size);
      n = left[Math.min(left.length - 1, Math.floor(-BIASED_SPREAD * Math.log(1 - rng())))];
    }
    called.push(n);
    calls.push({ number: n, byUserId: ids[me] });
    const won = new Set(layouts.map((l, i) => (linesOn(l, called, pattern) >= linesToWin ? seats[i].team : null)).filter((t): t is TeamId => t !== null));
    if (won.size > 0) {
      const share = 1 / won.size;
      return { red: won.has('red') ? share : 0, blue: won.has('blue') ? share : 0, calls: called.length };
    }
  }
  return { red: 0.5, blue: 0.5, calls: max };
}
