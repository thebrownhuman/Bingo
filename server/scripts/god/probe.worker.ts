/** Worker for scripts/god/probe.ts. */
import { parentPort } from 'worker_threads';
import { GOD_TABLES, probeAvoid } from '../../src/godmode/godSuggest.bench';

parentPort!.on('message', (task: { id: number; table: number; seeds: number[]; rollouts: number; search: object }) => {
  const probes = task.seeds.flatMap((seed) => probeAvoid(GOD_TABLES[task.table].opponents, seed, task.rollouts, task.search));
  parentPort!.postMessage({ id: task.id, probes });
});
