/** Worker for scripts/bot/study.ts: plays the games it is sent. */
import { parentPort } from 'worker_threads';
import { EXPERIMENTS, playGame } from '../../src/bot/bot.study';

export interface StudyTask {
  id: number;
  exp: string;
  table: number;
  variant: number;
  seeds: number[];
}

parentPort!.on('message', (task: StudyTask) => {
  const e = EXPERIMENTS[task.exp];
  const games = task.seeds.map((seed) => playGame(e.tables[task.table], e.variants[task.variant], seed));
  parentPort!.postMessage({ id: task.id, games });
});
