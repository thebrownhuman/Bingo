/**
 * Worker thread for the God mode search (godSearch.ts), so a search of up to
 * BUDGET_MS never runs on the event loop. Started by godSuggestPool.ts.
 *
 * Also runs fair hints (hints/fairHint.ts) for the same reason.
 *
 * In: `{ id, kind, input, opts }`. Out: `{ id, result }` (a hint may be null) or `{ id, error }`.
 */
import { parentPort } from 'worker_threads';
import { SearchInput, SearchOptions, searchSuggestion } from './godSearch';
import { HintOptions, HintView, fairHint } from '../hints/fairHint';

type Job = { id: number; kind?: 'search'; input: SearchInput; opts: SearchOptions } | { id: number; kind: 'hint'; input: HintView; opts: HintOptions };

parentPort?.on('message', (job: Job) => {
  try {
    const result = job.kind === 'hint' ? fairHint(job.input, job.opts) : searchSuggestion(job.input, job.opts);
    parentPort!.postMessage({ id: job.id, result });
  } catch (err) {
    parentPort!.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
  }
});
