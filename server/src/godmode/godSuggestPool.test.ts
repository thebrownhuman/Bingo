import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { SearchInput, searchSuggestion } from './godSearch';
import { SearchPool, StaleJob } from './godSuggestPool';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...IDENTITY].reverse();
const INPUT: SearchInput = {
  holderId: 'h',
  seats: [
    { userId: 'h', layout: IDENTITY, model: 'human' },
    { userId: 'o', layout: REVERSED, model: 'lethal' },
  ],
  calls: [3, 11, 19, 24, 7, 15, 20, 1, 9, 12].map((number, i) => ({ number, byUserId: i % 2 ? 'o' : 'h' })),
};
const OPTS = { budgetMs: Infinity, maxRollouts: 300 };

/** Stand-in workers, written as plain .js so they start without ts-node. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'god-pool-'));
function fakeWorker(name: string, body: string) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `const { parentPort } = require('worker_threads');\n${body}\n`);
  return () => ({ file, execArgv: [] });
}
const silent = fakeWorker('silent.js', `parentPort.on('message', () => {});`);
const crashing = fakeWorker('crash.js', `parentPort.on('message', () => { process.exit(3); });`);

const pools: SearchPool[] = [];
const pool = (...args: ConstructorParameters<typeof SearchPool>) => {
  const p = new SearchPool(...args);
  pools.push(p);
  return p;
};
afterAll(() => {
  for (const p of pools) p.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('SearchPool', () => {
  it('runs the search on a worker thread: same answer as in-process', async () => {
    const result = await pool(1).run(INPUT, OPTS, () => false);
    expect(result).toEqual(searchSuggestion(INPUT, OPTS));
  }, 60_000);

  it('drops a queued job whose position moved on, unrun', async () => {
    const p = pool(1);
    const first = p.run(INPUT, OPTS, () => false);
    const stale = p.run(INPUT, OPTS, () => true);
    await expect(stale).rejects.toBeInstanceOf(StaleJob);
    await expect(first).resolves.toMatchObject({ method: expect.any(String) });
  }, 60_000);

  it('rejects a job not answered in time, and starts a fresh worker for the next', async () => {
    const p = pool(1, 150, silent);
    await expect(p.run(INPUT, OPTS, () => false)).rejects.toThrow(/timed out/);
    await expect(p.run(INPUT, OPTS, () => false)).rejects.toThrow(/timed out/);
  });

  it('rejects when the worker dies or cannot start, then pauses instead of retrying forever', async () => {
    const p = pool(1, 5_000, crashing);
    await expect(p.run(INPUT, OPTS, () => false)).rejects.toThrow(/exited/);
    const missing = pool(1, 5_000, () => ({ file: path.join(dir, 'no-such-worker.js'), execArgv: [] }));
    for (let i = 0; i < 3; i++) await expect(missing.run(INPUT, OPTS, () => false)).rejects.toThrow();
    await expect(missing.run(INPUT, OPTS, () => false)).rejects.toThrow(/paused/);
  });
});
