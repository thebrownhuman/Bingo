import { Worker } from 'worker_threads';

/** Cost factor for every password hash. Unchanged from the hashes already on disk. */
export const BCRYPT_ROUNDS = 10;
/** Worker threads running bcrypt. Two keep a login burst off the event loop without starving the game of CPU. */
export const DEFAULT_HASHER_WORKERS = 2;
/** Jobs allowed to wait for a free worker. Past this a request fails fast with a 503 instead of piling up. */
export const DEFAULT_HASHER_QUEUE = 256;

/**
 * bcryptjs is pure JS: even its async calls burn about 50 ms of CPU per hash
 * on whatever thread runs them. On the main thread a burst of logins blocks
 * every live game for seconds, so hash and compare run in worker threads.
 *
 * The worker is inline source rather than a separate file, so it runs the
 * same from `src` under ts-node or vitest and from `dist`, with no build step
 * and no native module in the Docker image.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
const bcrypt = require(workerData.bcryptPath);
parentPort.on('message', (job) => {
  let reply;
  try {
    const result = job.op === 'hash' ? bcrypt.hashSync(job.password, job.rounds) : bcrypt.compareSync(job.password, job.hash);
    reply = { id: job.id, result };
  } catch (err) {
    reply = { id: job.id, error: String((err && err.message) || err) };
  }
  parentPort.postMessage(reply);
});
`;

/** Too many password jobs already waiting. Routes answer 503 (see app.ts). */
export class PasswordHasherBusyError extends Error {
  constructor() {
    super('Password hashing queue is full.');
    this.name = 'PasswordHasherBusyError';
  }
}

type Job =
  | { id: number; op: 'hash'; password: string; rounds: number }
  | { id: number; op: 'compare'; password: string; hash: string };

interface Pending {
  job: Job;
  resolve: (value: string | boolean) => void;
  reject: (err: Error) => void;
}

interface Slot {
  worker: Worker;
  current: Pending | null;
}

export interface PasswordHasherOptions {
  workers?: number;
  maxQueue?: number;
}

export class PasswordHasherPool {
  private readonly size: number;
  private readonly maxQueue: number;
  private readonly slots: Slot[] = [];
  private readonly queue: Pending[] = [];
  private nextId = 1;
  private holders = 0;

  constructor(options: PasswordHasherOptions = {}) {
    this.size = Math.max(1, Math.floor(options.workers ?? DEFAULT_HASHER_WORKERS));
    this.maxQueue = Math.max(0, Math.floor(options.maxQueue ?? DEFAULT_HASHER_QUEUE));
  }

  hash(password: string, rounds: number = BCRYPT_ROUNDS): Promise<string> {
    return this.run({ id: this.nextId++, op: 'hash', password: String(password), rounds }) as Promise<string>;
  }

  compare(password: string, hash: string): Promise<boolean> {
    return this.run({ id: this.nextId++, op: 'compare', password: String(password), hash: String(hash) }) as Promise<boolean>;
  }

  /** Jobs running plus jobs waiting. */
  get pending(): number {
    return this.queue.length + this.slots.filter((slot) => slot.current).length;
  }

  /**
   * One per live server sharing this pool (the pool is a process singleton).
   * Pair with `release`, which closes the pool only when the last holder lets
   * go, so one server closing never kills another server's jobs.
   */
  retain(): void {
    this.holders += 1;
  }

  /** Drops one holder; closes the pool when none are left. */
  async release(): Promise<void> {
    if (this.holders > 0) this.holders -= 1;
    if (this.holders === 0) await this.close();
  }

  /**
   * Stops every worker. Jobs still waiting or running are rejected. The pool
   * stays usable: the next job starts fresh workers (a test server, or a
   * restart in the same process, may reuse it).
   */
  async close(): Promise<void> {
    const closed = new Error('Password hasher closed.');
    for (const pending of this.queue.splice(0)) pending.reject(closed);
    const slots = this.slots.splice(0);
    for (const slot of slots) {
      slot.current?.reject(closed);
      slot.current = null;
    }
    await Promise.all(slots.map((slot) => slot.worker.terminate().catch(() => undefined)));
  }

  private run(job: Job): Promise<string | boolean> {
    return new Promise((resolve, reject) => {
      const idle = this.idleSlot();
      if (!idle && this.queue.length >= this.maxQueue) {
        reject(new PasswordHasherBusyError());
        return;
      }
      const pending: Pending = { job, resolve, reject };
      if (idle) this.dispatch(idle, pending);
      else this.queue.push(pending);
    });
  }

  /** A worker with nothing to do, starting one if the pool isn't full yet. */
  private idleSlot(): Slot | undefined {
    const free = this.slots.find((slot) => !slot.current);
    if (free) return free;
    if (this.slots.length < this.size) return this.spawn();
    return undefined;
  }

  private dispatch(slot: Slot, pending: Pending): void {
    slot.current = pending;
    // Busy workers keep the process alive until the answer is back; idle ones don't.
    slot.worker.ref();
    slot.worker.postMessage(pending.job);
  }

  private spawn(): Slot {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { bcryptPath: require.resolve('bcryptjs') } });
    const slot: Slot = { worker, current: null };
    worker.on('message', (reply: { id: number; result?: string | boolean; error?: string }) => {
      const pending = slot.current;
      if (!pending || pending.job.id !== reply.id) return;
      slot.current = null;
      if (reply.error !== undefined) pending.reject(new Error(reply.error));
      else pending.resolve(reply.result as string | boolean);
      this.pump(slot);
    });
    const lost = (err: Error) => {
      const index = this.slots.indexOf(slot);
      if (index === -1) return; // Already closed on purpose.
      this.slots.splice(index, 1);
      slot.current?.reject(err);
      slot.current = null;
      // Someone may still be waiting: start a replacement for them.
      const next = this.queue.shift();
      if (next) this.dispatch(this.spawn(), next);
    };
    worker.on('error', (err) => {
      console.error('[auth] password worker failed:', err);
      lost(err instanceof Error ? err : new Error(String(err)));
    });
    worker.on('exit', (code) => lost(new Error(`Password worker exited with code ${code}.`)));
    // Adding a 'message' listener refs a Worker again, so unref after the
    // listeners: an idle worker never keeps the process alive on its own,
    // and dispatch refs it while a job is in flight.
    worker.unref();
    this.slots.push(slot);
    return slot;
  }

  private pump(slot: Slot): void {
    const next = this.queue.shift();
    if (next) this.dispatch(slot, next);
    else slot.worker.unref();
  }
}

/** A positive integer from an env value; unset, empty or anything else -> undefined (the default). */
export function envInt(value: string | undefined): number | undefined {
  const n = Number(value);
  return value !== undefined && Number.isInteger(n) && n > 0 ? n : undefined;
}

/** The pool every route uses. Workers start on the first password check. */
export const passwordHasher = new PasswordHasherPool({
  workers: envInt(process.env.BCRYPT_WORKERS),
  maxQueue: envInt(process.env.BCRYPT_QUEUE),
});
