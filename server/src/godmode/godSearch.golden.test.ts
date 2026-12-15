/**
 * 5x5 regression: the search gives exactly the answers it gave before 6x6
 * support (two-word cell sets) and teams. The positions and answers in
 * godSearch.golden.json were recorded with `npm run god:golden` on the
 * one-word search, under deterministic options (a fixed rollout cap, a
 * clock that never moves), across every bench table, swaps off and on.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { SearchInput, SearchResult, searchSuggestion } from './godSearch';

const OPTS = { maxRollouts: 1500, budgetMs: 1e9, now: () => 0 };
const cases: { input: SearchInput; result: SearchResult }[] = JSON.parse(readFileSync(join(__dirname, 'godSearch.golden.json'), 'utf8'));

describe('godSearch 5x5 golden answers', () => {
  it('covers every kind of answer', () => {
    const methods = new Set(cases.map((c) => c.result.method));
    expect([...methods].sort()).toEqual(['exact', 'rollouts', 'swap', 'win']);
    expect(cases.length).toBeGreaterThan(100);
  });

  it('gives the same pick, avoid list, win chance, swap and effort as before', () => {
    const diffs: string[] = [];
    cases.forEach((c, i) => {
      const got = searchSuggestion(c.input, OPTS);
      const want = c.result;
      const same =
        got.best === want.best &&
        got.method === want.method &&
        got.work === want.work &&
        JSON.stringify(got.avoid) === JSON.stringify(want.avoid) &&
        JSON.stringify(got.swap) === JSON.stringify(want.swap) &&
        (got.winChance === want.winChance || (got.winChance !== null && want.winChance !== null && Math.abs(got.winChance - want.winChance) < 1e-12));
      if (!same) diffs.push(`#${i}: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
    });
    expect(diffs).toEqual([]);
  });
});
