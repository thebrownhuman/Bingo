/** Worker for scripts/bot/patterns.ts: plays the games it is sent. */
import { parentPort } from 'worker_threads';
import { SeatKind, seatLabel, simulateGame } from '../../src/bot/bot.sim';
import { seededRng } from '../../src/bot/bot.rng';
import type { WinPattern } from '../../src/types';

export interface PatternTask {
  id: number;
  table: string;
  size: 5 | 6;
  pattern: WinPattern;
  games: number;
  seed: number;
  samples: number;
}

/** Per game: Lethal's and Hard's win share (per seat, Hards pooled). */
export interface PatternRow {
  table: string;
  size: 5 | 6;
  pattern: WinPattern;
  lethal: number[];
  hard: number[];
  calls: number;
}

const lethal: SeatKind = { kind: 'bot', level: 'lethal' };
const hard: SeatKind = { kind: 'bot', level: 'hard' };
const person: SeatKind = { kind: 'biased' };
const SEATS: Record<string, SeatKind[]> = {
  '1v1': [lethal, hard],
  'L+H+2p': [lethal, hard, person, person],
  'L+2H': [lethal, hard, hard],
};

parentPort!.on('message', (task: PatternTask) => {
  const seats = SEATS[task.table];
  const rng = seededRng(task.seed);
  const row: PatternRow = { table: task.table, size: task.size, pattern: task.pattern, lethal: [], hard: [], calls: 0 };
  const share = (score: number[], label: string) => {
    const idx = seats.map((s, i) => (seatLabel(s) === label ? i : -1)).filter((i) => i >= 0);
    return idx.reduce((a, i) => a + score[i], 0) / idx.length;
  };
  for (let g = 0; g < task.games; g++) {
    const r = simulateGame(seats, rng, task.size, task.pattern, { budgetMs: Infinity, maxSamples: task.samples });
    row.lethal.push(share(r.score, 'lethal'));
    row.hard.push(share(r.score, 'hard'));
    row.calls += r.calls;
  }
  parentPort!.postMessage(row);
});
