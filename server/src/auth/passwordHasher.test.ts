import { execFileSync } from 'child_process';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS, PasswordHasherBusyError, PasswordHasherPool, envInt } from './passwordHasher';

const pools: PasswordHasherPool[] = [];
function pool(options: ConstructorParameters<typeof PasswordHasherPool>[0] = {}): PasswordHasherPool {
  const created = new PasswordHasherPool(options);
  pools.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.close()));
});

describe('PasswordHasherPool', () => {
  it('hashes at the same cost factor as before, and the hash verifies', async () => {
    const hasher = pool();
    const hash = await hasher.hash('correct horse 1');
    expect(BCRYPT_ROUNDS).toBe(10);
    expect(bcrypt.getRounds(hash)).toBe(10);
    expect(hash).toMatch(/^\$2[ab]\$10\$/);
    expect(await hasher.compare('correct horse 1', hash)).toBe(true);
    expect(await hasher.compare('wrong horse 1', hash)).toBe(false);
    // Hashes it makes still verify with plain bcryptjs (and so with older builds of this server).
    expect(bcrypt.compareSync('correct horse 1', hash)).toBe(true);
  });

  it('verifies existing $2a$ and $2b$ hashes made on the main thread', async () => {
    const hasher = pool();
    const legacyA = bcrypt.hashSync('old-password-1', 10);
    expect(legacyA.startsWith('$2a$10$')).toBe(true);
    // $2b$ is the same algorithm (it only fixed a length bug in another implementation), as written by native bcrypt.
    const legacyB = '$2b$' + legacyA.slice(4);
    expect(await hasher.compare('old-password-1', legacyA)).toBe(true);
    expect(await hasher.compare('old-password-1', legacyB)).toBe(true);
    expect(await hasher.compare('old-password-2', legacyB)).toBe(false);
  });

  it('answers false for a malformed hash instead of hanging', async () => {
    const hasher = pool();
    expect(await hasher.compare('x', 'not-a-hash')).toBe(false);
    // The worker survives and takes the next job.
    expect(await hasher.compare('x', bcrypt.hashSync('x', 4))).toBe(true);
  });

  it('keeps the event loop free while a burst of compares runs', async () => {
    const hasher = pool({ workers: 2 });
    const hash = bcrypt.hashSync('burst-password-1', 10);
    await hasher.compare('warm up', hash); // Start a worker outside the timed part.

    let maxGap = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: 12 }, () => hasher.compare('burst-password-1', hash)));
    const elapsed = performance.now() - started;
    clearInterval(ticker);

    expect(results.every(Boolean)).toBe(true);
    // Twelve cost-10 compares take hundreds of ms of CPU; on the main thread
    // the ticker would see one gap that long. Off it, ticks keep coming.
    expect(elapsed).toBeGreaterThan(150);
    expect(maxGap).toBeLessThan(100);
  });

  it('refuses work past the queue bound with a busy error', async () => {
    const hasher = pool({ workers: 1, maxQueue: 2 });
    const hash = bcrypt.hashSync('queued-1', 10);
    const accepted = [hasher.compare('queued-1', hash), hasher.compare('queued-1', hash), hasher.compare('queued-1', hash)];
    await expect(hasher.compare('queued-1', hash)).rejects.toBeInstanceOf(PasswordHasherBusyError);
    expect(hasher.pending).toBe(3);
    expect(await Promise.all(accepted)).toEqual([true, true, true]);
    expect(hasher.pending).toBe(0);
  });

  it('close rejects queued and running jobs, and the pool starts fresh workers afterwards', async () => {
    const hasher = pool({ workers: 1 });
    const hash = bcrypt.hashSync('closing-1', 10);
    const running = expect(hasher.compare('closing-1', hash)).rejects.toThrow('Password hasher closed.');
    const waiting = expect(hasher.compare('closing-1', hash)).rejects.toThrow('Password hasher closed.');
    await hasher.close();
    await running;
    await waiting;
    expect(hasher.pending).toBe(0);
    expect(await hasher.compare('closing-1', hash)).toBe(true);
  });

  it('release closes only when the last holder lets go', async () => {
    const hasher = pool({ workers: 1 });
    hasher.retain();
    hasher.retain();
    const hash = bcrypt.hashSync('shared-1', 10);
    const running = hasher.compare('shared-1', hash);
    await hasher.release(); // One server closes; the other still holds the pool.
    expect(await running).toBe(true);
    const last = expect(hasher.compare('shared-1', hash)).rejects.toThrow('Password hasher closed.');
    await hasher.release(); // The last one closes it.
    await last;
  });

  it('keeps the process alive while a job runs, and lets it exit once idle', () => {
    // A script whose only pending work is a hash must still get the answer.
    const script = [
      "const { passwordHasher } = require('./src/auth/passwordHasher');",
      "passwordHasher.hash('alive-password-1').then((h) => console.log('hashed ' + h.slice(0, 7)));",
    ].join('\n');
    const out = execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', script], {
      cwd: path.resolve(__dirname, '../..'),
      encoding: 'utf8',
      timeout: 30_000,
    });
    // It printed the hash, and execFileSync returning at all means the idle worker didn't hold the process open.
    expect(out).toContain('hashed $2a$10$');
  });
});

describe('envInt (BCRYPT_WORKERS, BCRYPT_QUEUE)', () => {
  it('reads a positive integer; unset, empty (compose passes "") or invalid means the default', () => {
    expect(envInt('3')).toBe(3);
    for (const value of [undefined, '', ' ', '0', '-1', '1.5', 'two']) expect(envInt(value)).toBeUndefined();
  });
});
