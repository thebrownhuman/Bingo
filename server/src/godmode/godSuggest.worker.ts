/**
 * Worker thread for the God mode search (godSearch.ts), so a search of up to
 * BUDGET_MS never runs on the event loop. Started by godSuggestPool.ts.
 *
 * In: `{ id, input, opts }`. Out: `{ id, result }` or `{ id, error }`.
 */
import { parentPort } from 'worker_threads';
import { SearchInput, SearchOptions, searchSuggestion } from './godSearch';

parentPort?.on('message', (job: { id: number; input: SearchInput; opts: SearchOptions }) => {
  try {
    parentPort!.postMessage({ id: job.id, result: searchSuggestion(job.input, job.opts) });
  } catch (err) {
    parentPort!.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
  }
});
