/** Worker for scripts/god/bench.ts: plays the games it is sent. */
import { parentPort } from 'worker_threads';
import { GOD_TABLES, HolderMode, simulateGodGame } from '../../src/godmode/godSuggest.bench';
import type { SearchOptions } from '../../src/godmode/godSearch';

export interface Task {
  id: number;
  table: number;
  mode: HolderMode;
  seeds: number[];
  search: SearchOptions;
  /** Board size (default 5). */
  size?: 5 | 6;
  /** The winning pattern (default Classic). */
  pattern?: import('../../src/types').WinPattern;
}

parentPort!.on('message', (task: Task) => {
  const opponents = GOD_TABLES[task.table].opponents;
  const games = task.seeds.map((seed) => {
    const r = simulateGodGame(opponents, task.mode, seed, { search: task.search, log: true, size: task.size, pattern: task.pattern });
    return { seed, won: r.won, solo: r.solo, share: r.share, calls: r.calls, swaps: r.swaps, decisions: r.decisions };
  });
  parentPort!.postMessage({ id: task.id, games });
});
