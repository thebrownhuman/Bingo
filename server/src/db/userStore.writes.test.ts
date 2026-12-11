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

describe('recent results (week and month leaderboards)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const at = (daysAgo: number, n = 0): string => new Date(Date.now() - daysAgo * DAY + n).toISOString();
  const dated = (n: number, playedAt: string, won = false): GameRecord => ({ ...game(n, won), playedAt });

  it('keeps every game of the window, past the history cap, newest first', async () => {
    const { userStore, GAME_HISTORY_LIMIT } = store;
    await userStore.upsert(alice());
    const total = GAME_HISTORY_LIMIT + 50;
    for (let n = 0; n < total; n++) userStore.recordGame('id-alice', dated(n, at(0, n), n % 2 === 0));
    const user = userStore.byId('id-alice')!;
    expect(user.games).toHaveLength(GAME_HISTORY_LIMIT);
    expect(user.recent).toHaveLength(total);
    expect(user.recent!.filter(([, won]) => won === 1)).toHaveLength(total / 2);
    expect(user.recent![0][0]).toBeGreaterThan(user.recent![total - 1][0]);
    await userStore.flush();
    expect(onDisk().recent).toHaveLength(total);
  });

  it('drops results older than the window when a game is recorded', async () => {
    const { userStore, RECENT_RESULTS_WINDOW_MS } = store;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await userStore.upsert(alice());
      userStore.recordGame('id-alice', dated(1, at(0), true));
      userStore.recordGame('id-alice', dated(2, at(0, 1)));
      vi.setSystemTime(Date.now() + RECENT_RESULTS_WINDOW_MS + DAY);
      userStore.recordGame('id-alice', dated(3, at(0), true));
      const user = userStore.byId('id-alice')!;
      expect(user.recent).toEqual([[Date.parse(user.games[0].playedAt), 1]]);
      expect(user.games).toHaveLength(3);
      expect(user.gamesPlayed).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never keeps more than the hard cap, dropping the oldest', async () => {
    const { userStore, RECENT_RESULTS_LIMIT } = store;
    await userStore.upsert(alice());
    const start = Date.now() - DAY;
    const total = RECENT_RESULTS_LIMIT + 5;
    for (let n = 0; n < total; n++) userStore.recordGame('id-alice', dated(n, new Date(start + n).toISOString()));
    const user = userStore.byId('id-alice')!;
    expect(user.recent).toHaveLength(RECENT_RESULTS_LIMIT);
    expect(user.recent![0][0]).toBe(start + total - 1);
    expect(user.recent![RECENT_RESULTS_LIMIT - 1][0]).toBe(start + 5);
  });

  it('seeds a file written before the field from its whole history, keeping only the window', async () => {
    // 250 games in the window (more than the cap) and 5 older ones; no `recent` field.
    const fresh = Array.from({ length: 250 }, (_, i) => dated(255 - i, at(1, -i), i < 100));
    const old = Array.from({ length: 5 }, (_, i) => dated(5 - i, at(40 + i), true));
    fs.writeFileSync(path.join(dir, 'alice.json'), JSON.stringify({ ...alice(), games: [...fresh, ...old] }));
    const user = store.userStore.byUsername('alice')!;
    expect(user.games).toHaveLength(200);
    expect(user.recent).toHaveLength(250);
    expect(user.recent!.filter(([, won]) => won === 1)).toHaveLength(100);
    expect(user.recent![0][0]).toBe(Date.parse(fresh[0].playedAt));
  });

  it('prunes and cleans a stored list on load', async () => {
    const recent = [[Date.now() - DAY, 1], ['bad', 1], [Date.now(), 0], [Date.now() - 40 * DAY, 1], null];
    fs.writeFileSync(path.join(dir, 'alice.json'), JSON.stringify({ ...alice(), recent }));
    const user = store.userStore.byUsername('alice')!;
    expect(user.recent).toEqual([recent[2], recent[0]]);
  });

  it('an account save keeps the stored results, whatever the saved copy holds', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    userStore.recordGame('id-alice', dated(1, at(0), true));
    userStore.recordGame('id-alice', dated(2, at(0, 1)));
    const before = userStore.byId('id-alice')!.recent;
    expect(before).toHaveLength(2);
    await userStore.upsert({ ...alice(), displayName: 'Alicia', recent: [] });
    expect(userStore.byId('id-alice')!.recent).toEqual(before);
    await userStore.flush();
    expect(onDisk().recent).toEqual(before);
    expect(onDisk().displayName).toBe('Alicia');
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
    await expect(saving).rejects.toMatchObject({ name: 'AccountSaveRefused', reason: 'account_gone' });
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

describe('account changes that read the account before a slow step', () => {
  // The routes read the account, await bcrypt, then save. Whatever landed in
  // between decides whether the save may go ahead.

  it('a change to an account deleted since it was read is refused, and the account stays deleted', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const read = userStore.byId('id-alice')!;
    expect(userStore.remove('id-alice')).toBe(true);

    await expect(userStore.upsert({ ...read, passwordHash: 'new-hash' })).rejects.toMatchObject({ reason: 'account_gone' });
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(userStore.byId('id-alice')).toBeUndefined();
    expect(userStore.byUsername('alice')).toBeUndefined();
    // A new account under the name is a new id, so it is not refused.
    await userStore.upsert({ ...alice(), id: 'id-alice-2' });
    expect(onDisk().id).toBe('id-alice-2');
  });

  it('two sign-outs that read the same tokenVersion both count: each goes one past the stored version', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const readByPlayer = userStore.byId('id-alice')!;
    const readByAdmin = userStore.byId('id-alice')!;

    const own = await userStore.upsert({ ...readByPlayer, passwordHash: 'player-hash' }, { revokeSessions: true });
    expect(own.tokenVersion).toBe(1);
    const reset = await userStore.upsert({ ...readByAdmin, passwordHash: 'admin-hash' }, { revokeSessions: true });
    // Not 1 again, which would have left the player's new token valid.
    expect(reset.tokenVersion).toBe(2);
    expect(onDisk()).toMatchObject({ passwordHash: 'admin-hash', tokenVersion: 2 });
  });

  it('a change that expects the tokenVersion it read is refused once another change has landed', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const read = userStore.byId('id-alice')!;
    await userStore.upsert({ ...read, passwordHash: 'admin-hash', mustChangePassword: true }, { revokeSessions: true });

    await expect(
      userStore.upsert({ ...read, passwordHash: 'player-hash' }, { revokeSessions: true, expectTokenVersion: read.tokenVersion })
    ).rejects.toMatchObject({ reason: 'account_changed' });
    expect(onDisk()).toMatchObject({ passwordHash: 'admin-hash', tokenVersion: 1, mustChangePassword: true });
    expect(userStore.byId('id-alice')).toMatchObject({ passwordHash: 'admin-hash', tokenVersion: 1 });
  });

  it('a save from a stale copy never lowers tokenVersion', async () => {
    const { userStore } = store;
    await userStore.upsert(alice());
    const stale = userStore.byId('id-alice')!;
    await userStore.upsert(stale, { revokeSessions: true });
    await userStore.upsert(stale, { revokeSessions: true });
    expect((await userStore.upsert({ ...stale, displayName: 'Al' })).tokenVersion).toBe(2);
    expect(onDisk()).toMatchObject({ displayName: 'Al', tokenVersion: 2 });
  });

  it('two new accounts under one username: the first to land keeps it, the other is refused', async () => {
    const { userStore } = store;
    // Both queued before either landed, as two creates that each passed the "taken?" check before hashing.
    const first = userStore.upsert({ ...alice(), id: 'id-alice-1', passwordHash: 'first' });
    const second = userStore.upsert({ ...alice(), id: 'id-alice-2', passwordHash: 'second' });
    await expect(first).resolves.toMatchObject({ id: 'id-alice-1' });
    await expect(second).rejects.toMatchObject({ reason: 'username_taken' });
    expect(onDisk()).toMatchObject({ id: 'id-alice-1', passwordHash: 'first' });
    expect(userStore.byUsername('alice')!.id).toBe('id-alice-1');
    expect(userStore.byId('id-alice-2')).toBeUndefined();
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
