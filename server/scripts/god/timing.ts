/**
 * npm run god:timing [-- games=40 size=6]
 * Single-threaded timing of one suggestion, with the production options
 * (BUDGET_MS, DP_MAX_LEFT, MAX_ROLLOUTS): on every holder turn of v2 games
 * on every bench table. Run it on an idle machine (not alongside the bench).
 *
 * - search: `searchSuggestion`, what a worker thread spends per turn;
 * - main thread: what `suggestionFor` does on the event loop itself
 *   (`decisive`: wins and swap plans), every turn;
 * - v1: the old engine, for comparison (it ran on the event loop).
 */
import { GOD_TABLES, simulateGodGame } from '../../src/godmode/godSuggest.bench';
import { computeSuggestion } from '../../src/godmode/godSuggest';
import { SearchInput, decisive, searchSuggestion } from '../../src/godmode/godSearch';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const games = Number(args.games ?? 40);
const size = args.size === '6' ? 6 : 5;

const byMethod = new Map<string, number[]>();
const bySize = new Map<number, number[]>();
const main: number[] = [];
const v1: number[] = [];
const mainSwap: number[] = [];
const swapSearch: number[] = [];
const offTurn: number[] = [];
const add = <K>(m: Map<K, number[]>, k: K, v: number) => (m.get(k) ?? m.set(k, []).get(k)!).push(v);

// Warm up the JIT first, like a server that has been running.
for (let g = 0; g < 5; g++) simulateGodGame(GOD_TABLES[5].opponents, 'v2', 99 + g, { size });

GOD_TABLES.forEach((table, t) => {
  for (let g = 0; g < games; g++) {
    const positions: SearchInput[] = [];
    simulateGodGame(table.opponents, 'v2', 31_000_000 + t * 10_007 + g, { size, onSearch: (input) => positions.push({ ...input, seats: input.seats.map((s) => ({ ...s, layout: [...s.layout] })), calls: [...input.calls] }) });
    for (const input of positions) {
      let t0 = performance.now();
      const instant = decisive({ ...input, swaps: true });
      main.push(performance.now() - t0);
      t0 = performance.now();
      const r = searchSuggestion(input);
      const ms = performance.now() - t0;
      if (!instant) {
        add(byMethod, r.method, ms);
        add(bySize, input.seats.length, ms);
      }
      // With the swap switch on, as live: staging search, swaps sized to a 30 s turn.
      const staged = { ...input, swaps: true, stage: true, swapMax: 54 };
      t0 = performance.now();
      const instantSwap = decisive(staged);
      mainSwap.push(performance.now() - t0);
      if (!instantSwap) {
        t0 = performance.now();
        searchSuggestion(staged);
        swapSearch.push(performance.now() - t0);
      }
      // Off the holder's turn the server answers on the main thread (decisive only).
      const next = input.seats.find((s) => s.userId !== input.holderId)!.userId;
      t0 = performance.now();
      decisive({ ...staged, swapMax: 4, onTurn: false, toCall: next });
      offTurn.push(performance.now() - t0);
      t0 = performance.now();
      computeSuggestion({ holderId: input.holderId, seats: input.seats.map((s) => ({ userId: s.userId, layout: s.layout, bot: s.model === 'human' ? null : s.model })), calls: input.calls });
      v1.push(performance.now() - t0);
    }
  }
});

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const row = (label: string, xs: number[]) => `| ${label} | ${xs.length} | ${q(xs, 0.5).toFixed(1)} | ${q(xs, 0.95).toFixed(1)} | ${q(xs, 0.99).toFixed(1)} | ${Math.max(...xs).toFixed(1)} |`;
const out = [`Single-thread timing, ${size}x${size}, production options, ${games} v2 games per table (${GOD_TABLES.length} tables). Milliseconds.`, '', '| what | n | p50 | p95 | p99 | max |', '|---|---:|---:|---:|---:|---:|'];
out.push(row('search, all searched turns', [...byMethod.values()].flat()));
for (const [m, xs] of [...byMethod].sort()) out.push(row(`search, ${m}`, xs));
for (const [p, xs] of [...bySize].sort((a, b) => a[0] - b[0])) out.push(row(`search, ${p} players`, xs));
out.push(row('main thread (decisive), every turn', main));
out.push(row('swaps on: search (stage), searched turns', swapSearch));
out.push(row('swaps on: main thread (decisive), every turn', mainSwap));
out.push(row('swaps on: off-turn step (main thread)', offTurn));
out.push(row('v1 (old engine), every turn', v1));
console.log(out.join('\n'));
