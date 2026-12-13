/**
 * npm run god:probe [-- games=60 rollouts=200]
 * Avoid-list precision for both engines: see probeAvoid in
 * src/godmode/godSuggest.bench.ts.
 */
import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import { GOD_TABLES, AvoidProbe } from '../../src/godmode/godSuggest.bench';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const games = Number(args.games ?? 60);
const rollouts = Number(args.rollouts ?? 200);
const workerCount = Number(args.workers ?? Math.max(1, os.cpus().length - 4));
const search = { budgetMs: Infinity, maxRollouts: 6000, dpMaxLeft: 16 };
const tasks: { id: number; table: number; seeds: number[]; rollouts: number; search: object }[] = [];
GOD_TABLES.forEach((_, table) => {
  for (let g = 0; g < games; g += 2) tasks.push({ id: tasks.length, table, seeds: [7_000_000 + table * 10_007 + g, 7_000_000 + table * 10_007 + g + 1].slice(0, games - g), rollouts, search });
});
const all: AvoidProbe[] = [];
const started = Date.now();
let next = 0;
let finished = 0;
function report() {
  const pct = (x: number) => (100 * x).toFixed(1);
  const lines = [
    `Avoid-list precision, ${games} games per table (${GOD_TABLES.length} tables), every searched holder turn; ${rollouts} real-policy playouts per number (common random numbers).`,
    'Rise = how much more often someone else wins after calling the number than after the engine\'s own best. Precision = share of avoided numbers with a rise above the threshold.',
    '',
    '| engine | avoided numbers | precision (rise > 0) | precision (rise >= 2 pts) | mean rise, avoided | mean rise, not avoided (3 random per turn) |',
    '|---|---:|---:|---:|---:|---:|',
  ];
  for (const engine of ['v1', 'v2'] as const) {
    const av = all.filter((p) => p.engine === engine && p.avoided);
    const no = all.filter((p) => p.engine === engine && !p.avoided);
    const mean = (xs: AvoidProbe[]) => xs.reduce((a, p) => a + p.rise, 0) / Math.max(1, xs.length);
    lines.push(`| ${engine} | ${av.length} | ${pct(av.filter((p) => p.rise > 0).length / av.length)} | ${pct(av.filter((p) => p.rise >= 0.02).length / av.length)} | ${pct(mean(av))} | ${pct(mean(no))} |`);
  }
  lines.push('', `(${((Date.now() - started) / 1000).toFixed(0)} s)`);
  console.log(lines.join('\n'));
}
for (let w = 0; w < Math.min(workerCount, tasks.length); w++) {
  const worker = new Worker(path.join(__dirname, 'probe.worker.ts'), { execArgv: ['--require', 'ts-node/register/transpile-only'] });
  const feed = () => (next < tasks.length ? worker.postMessage(tasks[next++]) : void worker.terminate());
  worker.on('message', (msg: { probes: AvoidProbe[] }) => {
    all.push(...msg.probes);
    if (++finished === tasks.length) report();
    feed();
  });
  worker.on('error', (e) => {
    console.error(e);
    process.exit(1);
  });
  feed();
}
