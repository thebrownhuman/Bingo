/**
 * Fast, pure game simulation for the benchmark: no engine, no timers, no
 * I/O. Same rules as the engine: random turn order, each call marks every
 * board, 5 lines wins, simultaneous winners are co-winners.
 */
import { LINES_TO_WIN } from '../game/board.util';
import { CallEntry, Level, LayoutStyle, PATTERNED_LAYOUTS, Rng, chooseCall, chooseLayout, linesOn, shuffleWith, uncalledNumbers } from './bot.strategy';

/** Who sits in a seat: a bot level, or a scripted human-like caller. */
export type SeatKind =
  | { kind: 'bot'; level: Level; layout?: LayoutStyle }
  /** Random board, calls the lowest uncalled number (doesn't look at the board). */
  | { kind: 'lowFirst' }
  /** Random board, calls a random number. */
  | { kind: 'random' }
  /** Lazy human: types a patterned board (1..25 by rows, columns, snaking, reversed) and calls greedily like `normal`. */
  | { kind: 'lazy' };

export function seatLabel(seat: SeatKind): string {
  if (seat.kind === 'bot') return seat.level + (seat.layout === 'random' ? '(rndLayout)' : '');
  return seat.kind;
}

export interface SimResult {
  /** Share of the win per seat: 1 for a sole winner, 1/k for each of k co-winners, 0 otherwise. */
  score: number[];
  calls: number;
}

function layoutFor(seat: SeatKind, rng: Rng): number[] {
  if (seat.kind === 'bot') return chooseLayout(rng, seat.layout ?? 'exploit');
  if (seat.kind === 'lazy') return [...PATTERNED_LAYOUTS[Math.floor(rng() * PATTERNED_LAYOUTS.length)]];
  return chooseLayout(rng, 'random');
}

export function simulateGame(seats: readonly SeatKind[], rng: Rng): SimResult {
  const ids = seats.map((_, i) => `p${i}`);
  const layouts = seats.map((s) => layoutFor(s, rng));
  const order = shuffleWith(seats.map((_, i) => i), rng);
  const called: number[] = [];
  const calls: CallEntry[] = [];
  let turn = 0;
  while (called.length < 25) {
    const seatIndex = order[turn % order.length];
    const seat = seats[seatIndex];
    let n: number;
    if (seat.kind === 'bot' || seat.kind === 'lazy') {
      const level: Level = seat.kind === 'bot' ? seat.level : 'normal';
      n = chooseCall(
        {
          selfId: ids[seatIndex],
          layout: layouts[seatIndex],
          called,
          calls,
          opponentIds: ids.filter((_, i) => i !== seatIndex),
          opponentLines: Object.fromEntries(ids.map((id, i) => [id, linesOn(layouts[i], called)]).filter(([id]) => id !== ids[seatIndex])),
        },
        level,
        rng
      );
    } else if (seat.kind === 'lowFirst') {
      n = uncalledNumbers(called)[0];
    } else {
      const left = uncalledNumbers(called);
      n = left[Math.floor(rng() * left.length)];
    }
    called.push(n);
    calls.push({ number: n, byUserId: ids[seatIndex] });
    const winners = layouts.map((l, i) => (linesOn(l, called) >= LINES_TO_WIN ? i : -1)).filter((i) => i >= 0);
    if (winners.length > 0) {
      const score = seats.map((_, i) => (winners.includes(i) ? 1 / winners.length : 0));
      return { score, calls: called.length };
    }
    turn++;
  }
  // Unreachable: with all 25 called every board has 12 lines.
  return { score: seats.map(() => 0), calls: 25 };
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
