import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameRecord, User } from '../types';

// Game-end saves used to rewrite the whole, ever-growing player file with
// writeFileSync on the event loop. Under load that blocked every room for up
// to 10 s. These pin the replacement: capped history, background writes that
// keep their order and coalesce, and failures that are logged, not thrown.

let dir: string;
let store: typeof import('./userStore');

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-writes-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  store = await import('./userStore');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.userStore.flush();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const alice = (): User => ({ id: 'id-alice', username: 'alice', passwordHash: 'h', displayName: 'Alice', role: 'player', tokenVersion: 0, mustChangePassword: false, games: [] });
const game = (n: number, won = false): GameRecord => ({ roomCode: `R${n}`, playedAt: `t${n}`, opponents: ['Bob'], won });
const onDisk = (): User => JSON.parse(fs.readFileSync(path.join(dir, 'alice.json'), 'utf-8'));

/** Holds fs.promises.writeFile calls until released, to keep a save in flight. */
function holdWrites() {
  const real = fs.promises.writeFile.bind(fs.promises);
  const held: Array<() => void> = [];
  const spy = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.promises.writeFile>) => {
    await new Promise<void>((release) => held.push(release));
    return real(...args);
  });
  const releaseNext = async () => {
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
    held.shift()!();
  };
  return { spy, releaseNext };
}

describe('game history cap', () => {
  it(`keeps the newest ${200} games and counts every game in the totals`, async () => {
    const { userStore, GAME_HISTORY_LIMIT } = store;
    expect(GAME_HISTORY_LIMIT).toBe(200);
    await userStore.upsert(alice());
    for (let n = 1; n <= 205; n++) userStore.recordGame('id-alice', game(n, n % 5 === 0));
    const user = userStore.byId('id-alice')!;
    expect(user.games).toHaveLength(200);
    expect(user.games[0].roomCode).toBe('R205');
    expect(user.games[199].roomCode).toBe('R6');
    expect(user.gamesPlayed).toBe(205);
    expect(user.gamesWon).toBe(41);
    await userStore.flush();
    const saved = onDisk();
    expect(saved.games).toHaveLength(200);
    expect(saved.games[0].roomCode).toBe('R205');
    expect(saved.gamesPlayed).toBe(205);
    expect(saved.gamesWon).toBe(41);
  });

  it('trims a long history written before the cap and keeps its real totals', async () => {
    const games = Array.from({ length: 250 }, (_, i) => game(250 - i, i < 10));
    fs.writeFileSync(path.join(dir, 'alice.json'), JSON.stringify({ ...alice(), games }));
    const user = store.userStore.byUsername('alice')!;
    expect(user.games).toHaveLength(200);
    expect(user.games[0].roomCode).toBe('R250');
    expect(user.gamesPlayed).toBe(250);
    expect(user.gamesWon).toBe(10);
  });
});

describe('background game-end saves', () => {
  it('recordGame returns without touching the disk on the event loop', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const writeSync = vi.spyOn(fs, 'writeFileSync');
    const renameSync = vi.spyOn(fs, 'renameSync');
    const readSync = vi.spyOn(fs, 'readFileSync');
    userStore.recordGame('id-alice', game(1));
    expect(writeSync).not.toHaveBeenCalled();
    expect(renameSync).not.toHaveBeenCalled();
    expect(readSync).not.toHaveBeenCalled();
    // Reads see the game at once; the file catches up.
    expect(userStore.byUsername('alice')!.games.map((g) => g.roomCode)).toEqual(['R1']);
    await userStore.flush();
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R1']);
  });

  it('coalesces games recorded while a save is in flight into one follow-up save, newest state last', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const { spy, releaseNext } = holdWrites();
    userStore.recordGame('id-alice', game(1));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    for (let n = 2; n <= 5; n++) userStore.recordGame('id-alice', game(n));
    expect(userStore.writeStats()).toMatchObject({ started: 1, coalesced: 3, inFlight: 1 });

    await releaseNext();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    // The first save landed with only game 1; the follow-up holds all five.
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R1']);
    await releaseNext();
    await userStore.flush();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R5', 'R4', 'R3', 'R2', 'R1']);
    expect(userStore.writeStats()).toMatchObject({ started: 2, failed: 0, inFlight: 0 });
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
  });

  it('keeps saves of different players independent', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    await userStore.upsert({ ...alice(), id: 'id-bob', username: 'bob', displayName: 'Bob' });
    userStore.recordGame('id-alice', game(1, true));
    userStore.recordGame('id-bob', game(1));
    await userStore.flush();
    expect(userStore.writeStats()).toMatchObject({ started: 2, coalesced: 0, failed: 0 });
    expect(onDisk().gamesWon).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'bob.json'), 'utf-8')).gamesWon).toBe(0);
  });

  it('an account change waits for a game save already in flight and keeps the games recorded so far', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const { spy, releaseNext } = holdWrites();
    userStore.recordGame('id-alice', game(1));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    // A password change that read the account before the games ended: its copy has none.
    let landed = false;
    const saving = userStore.upsert({ ...alice(), passwordHash: 'new-hash', tokenVersion: 1 }).then(() => (landed = true));
    userStore.recordGame('id-alice', game(2));
    await new Promise((resolve) => setImmediate(resolve));
    expect(landed).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    // Until the change is on disk, reads return the account as it was.
    expect(userStore.byUsername('alice')!.passwordHash).toBe('h');

    await releaseNext(); // game 1's save, with the old account
    await releaseNext(); // the account change
    await saving;
    expect(onDisk()).toMatchObject({ passwordHash: 'new-hash', tokenVersion: 1, gamesPlayed: 2 });
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R2', 'R1']);
    expect(userStore.byUsername('alice')).toMatchObject({ passwordHash: 'new-hash', tokenVersion: 1, gamesPlayed: 2 });

    await releaseNext(); // game 2's own save, queued behind the account change
    await userStore.flush();
    expect(onDisk()).toMatchObject({ passwordHash: 'new-hash', tokenVersion: 1, gamesPlayed: 2 });
  });

  it('a game save stalled before its rename never lands over a newer account save, even when the next save fails', async () => {
    // The stale copy used to be renamed over the new password hash, and only
    // a follow-up save put the hash back. If that save failed, or the process
    // died first, a restart loaded the old hash and tokenVersion: a password
    // change undone, a revoked session valid again.
    const { userStore } = store;
    await userStore.upsert(alice());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const realRename = fs.promises.rename.bind(fs.promises);
    const stall: { release?: () => void } = {};
    let renames = 0;
    let accountSaved = false;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      renames += 1;
      // The game save: its copy, with the old account, is written and waits here.
      if (renames === 1) await new Promise<void>((release) => (stall.release = release));
      // Every rename after the account change has returned fails, as on a full disk.
      else if (accountSaved) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return realRename(from, to);
    });

    userStore.recordGame('id-alice', game(1));
    await vi.waitFor(() => expect(stall.release).toBeDefined());
    const saving = userStore.upsert({ ...alice(), passwordHash: 'new-hash', tokenVersion: 1 });
    void saving.then(() => (accountSaved = true));
    userStore.recordGame('id-alice', game(2));
    stall.release!();
    await saving;
    userStore.recordGame('id-alice', game(3));
    await userStore.flush();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('could not save alice'), expect.any(Error));

    // What a restart would load.
    expect(onDisk()).toMatchObject({ passwordHash: 'new-hash', tokenVersion: 1 });
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R2', 'R1']);
    vi.resetModules();
    const restarted = (await import('./userStore')).userStore;
    expect(restarted.byId('id-alice')).toMatchObject({ passwordHash: 'new-hash', tokenVersion: 1 });
  });

  it('an account deleted while its account save is in flight stays deleted', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const { spy, releaseNext } = holdWrites();
    const saving = userStore.upsert({ ...alice(), passwordHash: 'new-hash', tokenVersion: 1 });
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(userStore.remove('id-alice')).toBe(true);
    await releaseNext();
    await saving;
    await userStore.flush();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(userStore.byUsername('alice')).toBeUndefined();
    expect(userStore.byId('id-alice')).toBeUndefined();

    // The name can be taken again.
    spy.mockRestore();
    await userStore.upsert({ ...alice(), id: 'id-alice-2' });
    expect(userStore.byUsername('alice')!.id).toBe('id-alice-2');
    expect(onDisk().id).toBe('id-alice-2');
  });

  it('a save in flight when the account is removed does not bring the file back', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const { spy, releaseNext } = holdWrites();
    userStore.recordGame('id-alice', game(1));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(userStore.remove('id-alice')).toBe(true);
    await releaseNext();
    await userStore.flush();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(userStore.byUsername('alice')).toBeUndefined();
    expect(userStore.byId('id-alice')).toBeUndefined();
  });
});

describe('failed game-end saves', () => {
  it('are logged, never thrown, leave the old file intact, and the next save writes everything', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));

    expect(() => userStore.recordGame('id-alice', game(1))).not.toThrow();
    await userStore.flush();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('could not save alice'), expect.any(Error));
    expect(userStore.writeStats().failed).toBe(1);
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    expect(onDisk().games).toEqual([]);
    // Still in memory, so the profile is right and the next save heals the file.
    expect(userStore.byUsername('alice')!.games.map((g) => g.roomCode)).toEqual(['R1']);

    userStore.recordGame('id-alice', game(2));
    await userStore.flush();
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R2', 'R1']);
  });

  it('a missing players directory is recreated, and an unwritable one only logs', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(fs.promises, 'mkdir').mockRejectedValueOnce(new Error('EACCES'));
    userStore.recordGame('id-alice', game(1));
    await expect(userStore.flush()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);

    fs.rmSync(dir, { recursive: true, force: true });
    userStore.recordGame('id-alice', game(2));
    await userStore.flush();
    expect(onDisk().games.map((g) => g.roomCode)).toEqual(['R2', 'R1']);
  });
});

describe('reads are served from memory', () => {
  it('byId and byUsername do not read the disk after the first load, and hand out copies', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const readdir = vi.spyOn(fs, 'readdirSync');
    const read = vi.spyOn(fs, 'readFileSync');
    const a = userStore.byId('id-alice')!;
    const b = userStore.byUsername('ALICE')!;
    expect(readdir).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    a.games.push(game(9));
    b.displayName = 'Changed';
    expect(userStore.byId('id-alice')).toMatchObject({ displayName: 'Alice', games: [] });
  });

  it('finds an account file added while the server runs, such as by the seed script', () => {
    const { userStore } = store;
    expect(userStore.all()).toEqual([]);
    fs.writeFileSync(path.join(dir, 'carol.json'), JSON.stringify({ ...alice(), id: 'id-carol', username: 'carol' }));
    expect(userStore.byUsername('carol')?.id).toBe('id-carol');
    expect(userStore.byId('id-carol')?.username).toBe('carol');
  });
});
