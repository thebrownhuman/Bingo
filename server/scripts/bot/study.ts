/**
 * npm run bot:study -- exp=baseline [games=1000 tables=0,1 variants=0,2 workers=N chunk=20 seed=1 out=file.json]
 * Bot and suggestion study (src/bot/bot.study.ts). Plays every table x
 * variant on the same seeds in worker threads and prints, per table, each
 * variant's win share (95% CI), its paired difference to variant 0 (95% CI)
 * and its time per decision.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import { EXPERIMENTS } from '../../src/bot/bot.study';
import type { GameResult } from '../../src/bot/bot.study';
import type { StudyTask } from './study.worker';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const expName = args.exp ?? 'baseline';
const exp = EXPERIMENTS[expName];
if (!exp) throw new Error(`Unknown exp ${expName}: ${Object.keys(EXPERIMENTS).join(', ')}`);
const games = Number(args.games ?? 1000);
const tables = args.tables ? args.tables.split(',').map(Number) : exp.tables.map((_, i) => i);
const variants = args.variants ? args.variants.split(',').map(Number) : exp.variants.map((_, i) => i);
const workerCount = Number(args.workers ?? Math.max(1, os.cpus().length - 8));
const CHUNK = Number(args.chunk ?? 20);
const seedBase = Number(args.seed ?? 1);

const tasks: StudyTask[] = [];
for (let g = 0; g < games; g += CHUNK)
  for (const table of tables)
    for (const variant of variants) {
      const seeds = Array.from({ length: Math.min(CHUNK, games - g) }, (_, i) => seedBase * 1_000_003 + table * 100_003 + g + i);
      tasks.push({ id: tasks.length, exp: expName, table, variant, seeds });
    }
const results = new Map<string, GameResult[]>();
const started = Date.now();
let next = 0;
let finished = 0;

function report(): void {
  const pct = (x: number) => (100 * x).toFixed(1);
  const out: string[] = [];
  const names = variants.map((v) => exp.variants[v].name);
  out.push(`exp=${expName}, ${games} games per table and variant (same deals for every variant). Share = 1 alone, 1/k for k co-winners. ± = 95% CI. Δ = paired difference to ${names[0]}, in points.`);
  out.push('');
  out.push(`| table | fair | ${names.map((n) => `${n} share`).join(' | ')} | ${names.slice(1).map((n) => `Δ ${n}`).join(' | ')} |`);
  out.push(`|---|---:|${names.map(() => '---:').join('|')}|${names.slice(1).map(() => '---:').join('|')}|`);
  const json: Record<string, unknown> = {};
  for (const t of tables) {
    const tab = exp.tables[t];
    const fair = 1 / (tab.opponents.length + 1);
    const per = variants.map((v) => (results.get(`${t}:${v}`) ?? []).sort((a, b) => a.seed - b.seed));
    const cells = per.map((gs) => {
      const m = gs.reduce((a, g) => a + g.share, 0) / gs.length;
      const sd = Math.sqrt(gs.reduce((a, g) => a + (g.share - m) ** 2, 0) / gs.length);
      return `${pct(m)} ± ${pct((1.96 * sd) / Math.sqrt(gs.length))}`;
    });
    const diffs = per.slice(1).map((gs) => {
      const d = gs.map((g, i) => g.share - per[0][i].share);
      const m = d.reduce((a, b) => a + b, 0) / d.length;
      const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / d.length);
      return `${m >= 0 ? '+' : ''}${pct(m)} ± ${pct((1.96 * sd) / Math.sqrt(d.length))}`;
    });
    out.push(`| ${tab.name} | ${pct(fair)} | ${cells.join(' | ')} | ${diffs.join(' | ')} |`);
    json[tab.name] = Object.fromEntries(per.map((gs, i) => [names[i], { shares: gs.map((g) => g.share), calls: gs.map((g) => g.calls) }]));
  }
  out.push('');
  out.push('Time per decision of seat 0 (ms, all tables):');
  out.push('| variant | decisions | p50 | p95 | p99 | max |');
  out.push('|---|---:|---:|---:|---:|---:|');
  variants.forEach((v, i) => {
    const ms: number[] = [];
    for (const t of tables) for (const g of results.get(`${t}:${v}`) ?? []) ms.push(...g.ms);
    ms.sort((a, b) => a - b);
    const q = (f: number) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(f * ms.length))].toFixed(1) : '-');
    out.push(`| ${names[i]} | ${ms.length} | ${q(0.5)} | ${q(0.95)} | ${q(0.99)} | ${ms.length ? ms[ms.length - 1].toFixed(1) : '-'} |`);
  });
  out.push('', `(${((Date.now() - started) / 1000).toFixed(0)} s, ${workerCount} workers)`);
  console.log(out.join('\n'));
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(json));
}

const workerFile = path.join(__dirname, 'study.worker.ts');
for (let w = 0; w < Math.min(workerCount, tasks.length); w++) {
  const worker = new Worker(workerFile, { execArgv: ['--require', 'ts-node/register/transpile-only'] });
  const feed = () => {
    if (next < tasks.length) worker.postMessage(tasks[next++]);
    else void worker.terminate();
  };
  worker.on('message', (msg: { id: number; games: GameResult[] }) => {
    const task = tasks[msg.id];
    const key = `${task.table}:${task.variant}`;
    if (!results.has(key)) results.set(key, []);
    results.get(key)!.push(...msg.games);
    finished++;
    if (finished % 100 === 0) process.stderr.write(`  ${finished}/${tasks.length} chunks, ${((Date.now() - started) / 1000).toFixed(0)} s\n`);
    if (finished === tasks.length) report();
    feed();
  });
  worker.on('error', (err) => {
    console.error(err);
    process.exit(1);
  });
  feed();
}
