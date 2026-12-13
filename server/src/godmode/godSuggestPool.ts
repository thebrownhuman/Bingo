/**
 * Runs God mode searches (godSearch.ts) and fair hints (hints/fairHint.ts) on
 * worker threads, so the event loop never waits on one.
 *
 * - POOL_SIZE workers, started on first use; each takes one job at a time,
 *   the rest queue in order.
 * - A queued job whose position has moved on (`isStale`) is dropped unrun.
 * - A job not answered within JOB_TIMEOUT_MS, or whose worker errors or
 *   exits, is rejected and its worker replaced; the caller falls back to
 *   the old engine (godSuggest.ts). After FAILS_TO_PAUSE failures in a row
 *   the pool rejects at once for PAUSE_MS rather than keep starting workers
 *   that do not work.
 *
 * From the .ts sources (dev server, tests) the worker loads through ts-node;
 * from the build it is the compiled .js next to this file.
 */
import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import type { SearchInput, SearchOptions, SearchResult } from './godSearch';
import type { Hint, HintOptions, HintView } from '../hints/fairHint';

export const POOL_SIZE = Math.max(1, Math.min(2, os.cpus().length - 1));
export const JOB_TIMEOUT_MS = 2_000;
const FAILS_TO_PAUSE = 3;
const PAUSE_MS = 60_000;

/** Rejection reason for a job dropped because its position moved on. */
export class StaleJob extends Error {
  constructor() {
    super('stale');
  }
}

export type SearchRunner = (input: SearchInput, opts: SearchOptions, isStale: () => boolean) => Promise<SearchResult>;
export type HintRunner = (view: HintView, opts: HintOptions, isStale: () => boolean) => Promise<Hint | null>;

interface Job {
  id: number;
  kind: 'search' | 'hint';
  input: SearchInput | HintView;
  opts: SearchOptions | HintOptions;
  isStale: () => boolean;
  resolve: (r: any) => void;
  reject: (e: Error) => void;
}

interface Slot {
  worker: Worker | null;
  job: Job | null;
  timer: NodeJS.Timeout | null;
}

function workerSpec(): { file: string; execArgv: string[] } {
  const fromTs = __filename.endsWith('.ts');
  return {
    file: path.join(__dirname, fromTs ? 'godSuggest.worker.ts' : 'godSuggest.worker.js'),
    // Resolved here, from the server's own modules: a bare name would resolve from the
    // process's working folder (the e2e harness starts the server from e2e/).
    execArgv: fromTs ? ['--require', require.resolve('ts-node/register/transpile-only')] : [],
  };
}

export class SearchPool {
  private readonly slots: Slot[];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private fails = 0;
  private pausedUntil = 0;

  constructor(
    size = POOL_SIZE,
    private readonly timeoutMs = JOB_TIMEOUT_MS,
    private readonly spec = workerSpec
  ) {
    this.slots = Array.from({ length: size }, () => ({ worker: null, job: null, timer: null }));
  }

  readonly run: SearchRunner = (input, opts, isStale) => this.enqueue<SearchResult>('search', input, opts, isStale);

  readonly runHint: HintRunner = (view, opts, isStale) => this.enqueue<Hint | null>('hint', view, opts, isStale);

  private enqueue<T>(kind: Job['kind'], input: Job['input'], opts: Job['opts'], isStale: () => boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (Date.now() < this.pausedUntil) {
        reject(new Error('search workers paused after repeated failures'));
        return;
      }
      this.queue.push({ id: this.nextId++, kind, input, opts, isStale, resolve, reject });
      this.pump();
    });
  }

  /** Stops every worker and rejects whatever is queued or running. */
  close(): void {
    for (const job of this.queue.splice(0)) job.reject(new Error('pool closed'));
    for (const slot of this.slots) this.fail(slot, new Error('pool closed'), false);
  }

  private pump(): void {
    for (const slot of this.slots) {
      if (slot.job) continue;
      let job: Job | undefined;
      while ((job = this.queue.shift()) && job.isStale()) job.reject(new StaleJob());
      if (!job) return;
      try {
        if (!slot.worker) slot.worker = this.spawn(slot);
        slot.job = job;
        slot.timer = setTimeout(() => this.fail(slot, new Error(`search timed out after ${this.timeoutMs} ms`), true), this.timeoutMs);
        slot.worker.postMessage({ id: job.id, kind: job.kind, input: job.input, opts: job.opts });
      } catch (err) {
        slot.job = job;
        this.fail(slot, err instanceof Error ? err : new Error(String(err)), true);
      }
    }
  }

  private spawn(slot: Slot): Worker {
    const { file, execArgv } = this.spec();
    const worker = new Worker(file, { execArgv });
    worker.on('message', (msg: { id: number; result?: SearchResult | Hint | null; error?: string }) => {
      const job = slot.job;
      if (slot.worker !== worker || !job || job.id !== msg.id) return;
      this.clear(slot);
      // A hint may be null; only an `error` means the job failed.
      if (msg.error === undefined && (msg.result || job.kind === 'hint')) {
        this.fails = 0;
        job.resolve(msg.result);
      } else job.reject(new Error(msg.error ?? 'search failed'));
      this.pump();
    });
    worker.on('error', (err) => {
      if (slot.worker === worker) this.fail(slot, err, true);
    });
    worker.on('exit', (code) => {
      if (slot.worker === worker) this.fail(slot, new Error(`search worker exited (${code})`), true);
    });
    // After the listeners (adding one refs a Worker again): a worker never keeps the process alive.
    worker.unref();
    return worker;
  }

  private clear(slot: Slot): void {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    slot.job = null;
  }

  /** The slot's worker is gone or useless: reject its job, drop it, carry on with a fresh one. */
  private fail(slot: Slot, err: Error, counts: boolean): void {
    const job = slot.job;
    const worker = slot.worker;
    this.clear(slot);
    slot.worker = null;
    if (worker) void worker.terminate().catch(() => undefined);
    if (counts && ++this.fails >= FAILS_TO_PAUSE) {
      this.pausedUntil = Date.now() + PAUSE_MS;
      this.fails = 0;
      for (const queued of this.queue.splice(0)) queued.reject(new Error('search workers paused after repeated failures'));
    }
    job?.reject(err);
    if (counts) this.pump();
  }
}
