/**
 * npm run god:speed [-- reps=5]
 * Fixed-work speed of the search: replays the golden 5x5 positions
 * (src/godmode/godSearch.golden.json) with their deterministic options
 * (a fixed rollout cap, no clock), so the time measures the search's own
 * speed, not the budget. Also times the same kind of positions on a 6x6
 * board (positions from 6x6 games), for the record. Milliseconds per
 * position, best of `reps` passes (least noise). Run on an idle machine.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { SearchInput, SearchOptions, searchSuggestion } from '../../src/godmode/godSearch';
import { GOD_TABLES, simulateGodGame } from '../../src/godmode/godSuggest.bench';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const reps = Number(args.reps ?? 5);
const OPTS: SearchOptions = { maxRollouts: 1500, budgetMs: 1e9, now: () => 0 };

function time(label: string, inputs: readonly SearchInput[]): void {
  const byMethod = new Map<string, number[]>();
  for (let r = 0; r < reps; r++) {
    inputs.forEach((input, i) => {
      const t0 = performance.now();
      const res = searchSuggestion(input, OPTS);
      const ms = performance.now() - t0;
      const per = byMethod.get(res.method) ?? byMethod.set(res.method, []).get(res.method)!;
      per[i] = Math.min(per[i] ?? Infinity, ms);
    });
  }
  for (const [method, xs] of [...byMethod].sort()) {
    const v = xs.filter((x) => x !== undefined);
    const total = v.reduce((a, b) => a + b, 0);
    console.log(`| ${label} | ${method} | ${v.length} | ${(total / v.length).toFixed(2)} | ${total.toFixed(0)} |`);
  }
}

const golden: { input: SearchInput }[] = JSON.parse(readFileSync(join(__dirname, '../../src/godmode/godSearch.golden.json'), 'utf8'));
// Warm up.
for (const c of golden.slice(0, 20)) searchSuggestion(c.input, OPTS);
console.log(`Fixed work (maxRollouts ${OPTS.maxRollouts}, no clock), best of ${reps}. ms per position.\n`);
console.log('| board | method | n | mean | total |\n|---|---|---:|---:|---:|');
time('5x5', golden.map((c) => c.input));

const six: SearchInput[] = [];
if (args.six !== '0') {
  GOD_TABLES.forEach((table, t) => {
    for (let g = 0; g < 2; g++) {
      simulateGodGame(table.opponents, 'v2', 88_000 + t * 101 + g, {
        size: 6,
        search: OPTS,
        onSearch: (input) => six.push({ ...input, seats: input.seats.map((s) => ({ ...s, layout: [...s.layout] })), calls: input.calls.map((c) => ({ ...c })) }),
      });
    }
  });
  time('6x6', six.filter((_, i) => i % 2 === 0));
}
