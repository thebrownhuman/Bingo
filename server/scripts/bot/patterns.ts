/**
 * npm run bot:patterns [-- games=2000 patterns=classic,corners,x,plus,frame,full sizes=5,6 tables=all samples=120 workers=4 seed=1]
 *
 * Lethal against Hard in every pattern. Each row is one table on one board
 * size and pattern: Lethal's share of the wins (a co-win counts its share)
 * and Hard's, with 95% CIs; "fair" is one seat's even share. Tables:
 *
 *   1v1        Lethal vs Hard, heads up
 *   L+H+2p     Lethal, Hard and two label-biased people
 *   L+2H       Lethal vs two Hards
 *
 * Bots play the boards they pick live (their pattern layout); people
 * arrange random boards. Lethal's search is capped by samples, not time,
 * so the numbers don't depend on the machine's load. Plays in worker
 * threads (at most `workers`, default 4, so other work keeps its CPU).
 * Pure simulation, no engine: see simulateGame in bot.sim.ts.
 */
import path from 'path';
import { Worker } from 'worker_threads';
import type { PatternTask, PatternRow } from './patterns.worker';
import type { WinPattern } from '../../src/types';

const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const games = Number(arg('games', '2000'));
const patterns = arg('patterns', 'classic,corners,x,plus,frame,full').split(',') as WinPattern[];
const sizes = arg('sizes', '5,6').split(',').map(Number) as (5 | 6)[];
const tablesArg = arg('tables', 'all');
const samples = Number(arg('samples', '120'));
const workerCount = Math.max(1, Math.min(4, Number(arg('workers', '4'))));
const seed = Number(arg('seed', '1'));
const CHUNK = 250;

const TABLES = ['1v1', 'L+H+2p', 'L+2H'].filter((t) => tablesArg === 'all' || tablesArg.split(',').includes(t));

const tasks: PatternTask[] = [];
for (const table of TABLES)
  for (const size of sizes)
    for (const pattern of patterns)
      for (let g = 0; g < games; g += CHUNK)
        tasks.push({ id: tasks.length, table, size, pattern, games: Math.min(CHUNK, games - g), seed: seed * 1_000_003 + tasks.length * 7919, samples });

const sums = new Map<string, { n: number; lethal: number[]; hard: number[]; calls: number }>();
const started = Date.now();
let next = 0;
let finished = 0;

function report(): void {
  console.log(`Patterns: Lethal vs Hard, ${games} games per row (win share per seat, 95% CI; a co-win counts its share)\n`);
  console.log('table    size  pattern   lethal%   ±ci    hard%    ±ci    fair%   L/H    calls');
  for (const table of TABLES)
    for (const size of sizes)
      for (const pattern of patterns) {
        const s = sums.get(`${table}|${size}|${pattern}`);
        if (!s) continue;
        const stat = (xs: number[]) => {
          const m = xs.reduce((a, b) => a + b, 0) / xs.length;
          const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
          return [m, 1.96 * Math.sqrt(v / xs.length)];
        };
        const [lm, lc] = stat(s.lethal);
        const [hm, hc] = stat(s.hard);
        const fair = 1 / ({ '1v1': 2, 'L+H+2p': 4, 'L+2H': 3 } as Record<string, number>)[table];
        const pct = (x: number) => (100 * x).toFixed(1).padStart(6);
        console.log(
          `${table.padEnd(8)} ${String(size).padEnd(5)} ${pattern.padEnd(9)} ${pct(lm)}  ${pct(lc)}  ${pct(hm)}  ${pct(hc)}  ${pct(fair)}  ${(hm > 0 ? lm / hm : Infinity).toFixed(2).padStart(5)}  ${(s.calls / s.n).toFixed(1).padStart(5)}`,
        );
      }
  console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s, ${workerCount} workers)`);
}

const workerFile = path.join(__dirname, 'patterns.worker.ts');
for (let w = 0; w < Math.min(workerCount, tasks.length); w++) {
  const worker = new Worker(workerFile, { execArgv: ['--require', 'ts-node/register/transpile-only'] });
  const feed = () => {
    if (next < tasks.length) worker.postMessage(tasks[next++]);
    else void worker.terminate();
  };
  worker.on('message', (row: PatternRow) => {
    const key = `${row.table}|${row.size}|${row.pattern}`;
    const s = sums.get(key) ?? { n: 0, lethal: [], hard: [], calls: 0 };
    s.n += row.lethal.length;
    s.lethal.push(...row.lethal);
    s.hard.push(...row.hard);
    s.calls += row.calls;
    sums.set(key, s);
    if (++finished === tasks.length) report();
    feed();
  });
  worker.on('error', (e) => {
    console.error(e);
    process.exit(1);
  });
  feed();
}
