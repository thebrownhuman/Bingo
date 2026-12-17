/**
 * npm run god:golden
 * Writes src/godmode/godSearch.golden.json: 5x5 positions from simulated
 * games (every bench table) with the search's answer for each, under
 * deterministic options (a fixed rollout cap, a clock that never moves).
 * godSearch.golden.test.ts replays them: a change to the search that is
 * meant to leave 5x5 alone must give exactly these answers. Regenerate only
 * when a 5x5 change is intended.
 */
import { writeFileSync } from 'fs';
import { join } from 'path';
import { GOD_TABLES, simulateGodGame } from '../../src/godmode/godSuggest.bench';
import { SearchInput, SearchOptions, searchSuggestion } from '../../src/godmode/godSearch';

export const GOLDEN_OPTS: SearchOptions = { maxRollouts: 1500, budgetMs: 1e9, now: () => 0, plainHumanPrior: true };
const GAMES_PER_TABLE = 2;
/** Every n-th holder turn, so the file stays small but covers rollouts, exact and decisive positions. */
const EVERY = 2;

const cases: { input: SearchInput; result: ReturnType<typeof searchSuggestion> }[] = [];
GOD_TABLES.forEach((table, t) => {
  for (let g = 0; g < GAMES_PER_TABLE; g++) {
    const positions: SearchInput[] = [];
    simulateGodGame(table.opponents, 'v2', 77_000 + t * 101 + g, {
      search: GOLDEN_OPTS,
      onSearch: (input) => positions.push({ ...input, seats: input.seats.map((s) => ({ ...s, layout: [...s.layout] })), calls: input.calls.map((c) => ({ ...c })) }),
    });
    positions.forEach((input, i) => {
      if (i % EVERY !== 0) return;
      for (const swaps of [false, true]) {
        const at = { ...input, swaps };
        cases.push({ input: at, result: searchSuggestion(at, GOLDEN_OPTS) });
      }
    });
  }
});
writeFileSync(join(__dirname, '../../src/godmode/godSearch.golden.json'), JSON.stringify(cases));
const methods = new Map<string, number>();
for (const c of cases) methods.set(c.result.method, (methods.get(c.result.method) ?? 0) + 1);
console.log(`${cases.length} cases`, Object.fromEntries(methods));
