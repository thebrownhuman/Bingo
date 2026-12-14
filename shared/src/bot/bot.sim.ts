/**
 * Fast, pure game simulation for the benchmark: no engine, no timers, no
 * I/O. Same rules as the engine: random turn order, each call marks every
 * board, 5 lines wins (6 on a 6x6 board), simultaneous winners are
 * co-winners.
 */
import { GRID_SIZE, boardSpec } from '../game/board.util';
import type { BoardSize } from '../types';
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

function layoutFor(seats: readonly SeatKind[], i: number, rng: Rng, size: BoardSize): number[] {
  const seat = seats[i];
  if (seat.kind === 'bot') {
    // Like the live bot: the default style depends only on which other seats are bots.
    const opponentIsBot = seats.filter((_, j) => j !== i).map((s) => s.kind === 'bot');
    return chooseLayout(rng, seat.layout ?? layoutStyleFor(seat.level, opponentIsBot), size);
  }
  if (seat.kind === 'lazy') {
    const patterned = patternedBoards(size);
    return [...patterned[Math.floor(rng() * patterned.length)]];
  }
  return chooseLayout(rng, 'random', size);
}

/**
 * Same information boundary as the live bot: each seat's strategy sees only
 * its own board, the called numbers, the call log and every player's public
 * line count. Other boards stay inside this function.
 */
export function simulateGame(seats: readonly SeatKind[], rng: Rng, size: BoardSize = GRID_SIZE): SimResult {
  const { max, linesToWin } = boardSpec(size);
  const ids = seats.map((_, i) => `p${i}`);
  const layouts = seats.map((_, i) => layoutFor(seats, i, rng, size));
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
        players: ids.map((userId, i) => ({ userId, linesCompleted: linesOn(layouts[i], called), quit: false })),
      };
      n = chooseCall(view, ids[seatIndex], level, rng);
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
    const winners = layouts.map((l, i) => (linesOn(l, called) >= linesToWin ? i : -1)).filter((i) => i >= 0);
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
export function runTable(seats: readonly SeatKind[], games: number, rng: Rng): SeatStats[] {
  const labels = [...new Set(seats.map(seatLabel))];
  const perLabel = labels.map(() => ({ sum: 0, sumSq: 0 }));
  for (let g = 0; g < games; g++) {
    const { score } = simulateGame(seats, rng);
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
