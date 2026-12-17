/**
 * npm run god:bench [-- games=2000 modes=lethal,v1,v2 pairs=v2-v1 tables=0,1,.. rollouts=6000 dp=16 workers=N size=6 pattern=corners]
 * npm run hints:bench [-- games=2000 ...]: modes none,greedy,hint, pairs hint-greedy,hint-none
 * God mode suggestion bench: see src/godmode/godSuggest.bench.ts.
 * Plays every table in parallel worker threads and prints win rates per
 * holder mode with 95% CIs, the paired v2 - v1 difference, win-chance
 * calibration and per-decision timing.
 */
import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import { GOD_TABLES, HolderMode } from '../../src/godmode/godSuggest.bench';
import type { Task } from './bench.worker';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const games = Number(args.games ?? 2000);
const modes = (args.modes ?? 'lethal,v1,v2').split(',') as HolderMode[];
const pairs = (args.pairs ?? 'v2-v1').split(',').map((p) => p.split('-') as [HolderMode, HolderMode]).filter(([a, b]) => modes.includes(a) && modes.includes(b));
const tables = args.tables ? args.tables.split(',').map(Number) : GOD_TABLES.map((_, i) => i);
const search = { budgetMs: Infinity, maxRollouts: Number(args.rollouts ?? 6000), dpMaxLeft: Number(args.dp ?? 16), rolloutFeed: args.feed === undefined ? undefined : Number(args.feed) };
const workerCount = Number(args.workers ?? Math.max(1, os.cpus().length - 4));
const CHUNK = Number(args.chunk ?? 25);
const seedBase = Number(args.seed ?? 20261213);
const size = args.size === '6' ? 6 : 5;
const pattern = (args.pattern ?? 'classic') as Task['pattern'];

interface Game { seed: number; won: boolean; solo: boolean; share: number; calls: number; swaps: number; decisions: { called: number; method: string; winChance: number | null; ms: number }[] }

const tasks: Task[] = [];
for (const table of tables)
  for (const mode of modes)
    for (let g = 0; g < games; g += CHUNK) {
      const seeds = Array.from({ length: Math.min(CHUNK, games - g) }, (_, i) => seedBase + table * 1_000_003 + g + i);
      tasks.push({ id: tasks.length, table, mode, seeds, search, size, pattern });
    }
const results = new Map<string, Game[]>();
const started = Date.now();
let next = 0;
let finished = 0;

function report(): void {
  const pct = (x: number) => (100 * x).toFixed(1);
  const ci = (p: number, n: number) => 1.96 * Math.sqrt((p * (1 - p)) / n);
  const out: string[] = [];
  out.push(`${size}x${size} board${pattern && pattern !== 'classic' ? `, pattern ${pattern}` : ''}. Games per table and mode: ${games}. Same deals (boards, turn order, seeds) in every mode. Search: ${search.maxRollouts} rollouts max, exact endgame at <= ${search.dpMaxLeft} numbers left.`);
  out.push(`Win = alone or co-winner. Share = 1 alone, 1/k for k co-winners. ± = 95% CI. Diffs are paired on win, per deal: ${pairs.map(([a, b]) => `${a} - ${b}`).join(', ') || 'none'}.`);
  out.push('');
  out.push(`| table | fair % | ${modes.map((m) => `${m} win %`).join(' | ')} | ${modes.map((m) => `${m} share %`).join(' | ')} |${pairs.map(([a, b]) => ` ${a} - ${b} (win pts) |`).join('')}`);
  out.push(`|---|---:|${modes.map(() => '---:').join('|')}|${modes.map(() => '---:').join('|')}|${pairs.map(() => '---:|').join('')}`);
  for (const t of tables) {
    const n = GOD_TABLES[t].opponents.length + 1;
    const cells: string[] = [];
    const shares: string[] = [];
    for (const m of modes) {
      const gs = results.get(`${t}:${m}`) ?? [];
      const w = gs.filter((g) => g.won).length / gs.length;
      cells.push(`${pct(w)} ± ${pct(ci(w, gs.length))}`);
      const s = gs.reduce((a, g) => a + g.share, 0) / gs.length;
      const sv = gs.reduce((a, g) => a + (g.share - s) ** 2, 0) / gs.length;
      shares.push(`${pct(s)} ± ${pct(1.96 * Math.sqrt(sv / gs.length))}`);
    }
    const diffs = pairs.map(([hi, lo]) => {
      const a = results.get(`${t}:${lo}`) ?? [];
      const b = results.get(`${t}:${hi}`) ?? [];
      const bySeed = new Map(a.map((g) => [g.seed, g.won ? 1 : 0]));
      const d = b.map((g) => (g.won ? 1 : 0) - (bySeed.get(g.seed) ?? 0));
      const mean = d.reduce((x, y) => x + y, 0) / d.length;
      const sd = Math.sqrt(d.reduce((x, y) => x + (y - mean) ** 2, 0) / d.length);
      return ` ${mean >= 0 ? '+' : ''}${pct(mean)} ± ${pct((1.96 * sd) / Math.sqrt(d.length))} |`;
    });
    out.push(`| ${GOD_TABLES[t].name} | ${pct(1 / n)} | ${cells.join(' | ')} | ${shares.join(' | ')} |${diffs.join('')}`);
  }
  // Calibration and timing of v2's decisions.
  for (const m of modes.filter((x) => x.startsWith('v2') || x.startsWith('swap') || x === 'hint')) {
    const bins = Array.from({ length: 10 }, () => ({ n: 0, p: 0, w: 0 }));
    const byMethod = new Map<string, number[]>();
    let swapsUsed = 0;
    let swapGames = 0;
    for (const t of tables)
      for (const g of results.get(`${t}:${m}`) ?? []) {
        if (g.swaps > 0) {
          swapsUsed += g.swaps;
          swapGames++;
        }
        for (const d of g.decisions) {
          if (!byMethod.has(d.method)) byMethod.set(d.method, []);
          byMethod.get(d.method)!.push(d.ms);
          if (d.winChance === null || d.method === 'win' || d.method === 'swap') continue;
          if (args.calib && d.method !== args.calib) continue;
          const b = bins[Math.min(9, Math.floor(d.winChance * 10))];
          b.n++;
          b.p += d.winChance;
          b.w += g.won ? 1 : 0;
        }
      }
    if (m !== 'hint') out.push('', `${m}: win-chance calibration (searched decisions, all tables). Predicted vs actual share of games won.`, '', '| predicted | decisions | mean predicted % | actually won % |', '|---|---:|---:|---:|');
    if (m !== 'hint') bins.forEach((b, i) => b.n && out.push(`| ${i * 10}-${i * 10 + 10}% | ${b.n} | ${pct(b.p / b.n)} | ${pct(b.w / b.n)} ± ${pct(ci(b.w / b.n, b.n))} |`));
    if (m === 'v2swap') out.push('', `v2swap: swaps made in ${swapGames} games, ${swapsUsed} in all.`);
    out.push('', `${m}: per-decision time in the bench (${workerCount} games at once, so slower than alone):`, '', '| method | decisions | p50 ms | p95 ms | p99 ms |', '|---|---:|---:|---:|---:|');
    for (const [method, ms] of byMethod) {
      ms.sort((x, y) => x - y);
      const q = (f: number) => ms[Math.min(ms.length - 1, Math.floor(f * ms.length))].toFixed(1);
      out.push(`| ${method} | ${ms.length} | ${q(0.5)} | ${q(0.95)} | ${q(0.99)} |`);
    }
  }
  out.push('', `(${((Date.now() - started) / 1000).toFixed(0)} s, ${workerCount} workers)`);
  console.log(out.join('\n'));
}

const workerFile = path.join(__dirname, 'bench.worker.ts');
for (let w = 0; w < Math.min(workerCount, tasks.length); w++) {
  const worker = new Worker(workerFile, { execArgv: ['--require', 'ts-node/register/transpile-only'] });
  const feed = () => {
    if (next < tasks.length) worker.postMessage(tasks[next++]);
    else void worker.terminate();
  };
  worker.on('message', (msg: { id: number; games: Game[] }) => {
    const task = tasks[msg.id];
    const key = `${task.table}:${task.mode}`;
    if (!results.has(key)) results.set(key, []);
    results.get(key)!.push(...msg.games);
    finished++;
    if (finished % 50 === 0) process.stderr.write(`  ${finished}/${tasks.length} chunks, ${((Date.now() - started) / 1000).toFixed(0)} s\n`);
    if (finished === tasks.length) report();
    feed();
  });
  worker.on('error', (err) => {
    console.error(err);
    process.exit(1);
  });
  feed();
}
