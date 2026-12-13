import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

let dir: string;
let userStore: typeof import('./userStore').userStore;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-players-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  ({ userStore } = await import('./userStore'));
});

afterAll(() => {
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const alice: User = { id: 'id-alice', username: 'alice', passwordHash: 'h', displayName: 'Alice', role: 'player', tokenVersion: 0, mustChangePassword: false, games: [] };

describe('P0 #5: atomic player file writes', () => {
  it('writes to a temp file and renames it over the real one, off the event loop', async () => {
    const rename = vi.spyOn(fs.promises, 'rename');
    const writeSync = vi.spyOn(fs, 'writeFileSync');
    const renameSync = vi.spyOn(fs, 'renameSync');
    await userStore.upsert(alice);
    expect(writeSync).not.toHaveBeenCalled();
    expect(renameSync).not.toHaveBeenCalled();
    writeSync.mockRestore();
    renameSync.mockRestore();
    expect(rename).toHaveBeenCalledTimes(1);
    const [from, to] = rename.mock.calls[0] as [string, string];
    expect(from).toMatch(/\.tmp$/);
    expect(path.resolve(to)).toBe(path.resolve(dir, 'alice.json'));
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    // Profile fields (totals, badges, createdAt...) ride along; profile/*.test.ts covers them.
    expect(userStore.byUsername('alice')).toMatchObject({ ...alice, gamesPlayed: 0, gamesWon: 0, recent: [] });
    rename.mockRestore();
  });

  it('a failed account save rejects, leaves the previous file and memory intact and no temp file behind', async () => {
    await userStore.upsert(alice);
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('EIO'));
    await expect(userStore.upsert({ ...alice, displayName: 'Changed' })).rejects.toThrow('EIO');
    rename.mockRestore();
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'alice.json'), 'utf-8')).displayName).toBe('Alice');
    expect(userStore.byUsername('alice')!.displayName).toBe('Alice');
  });

  it('a failed game-end save leaves the previous file intact and no temp file behind', async () => {
    await userStore.upsert(alice);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('EIO'));
    userStore.recordGame('id-alice', { roomCode: 'ABCD', playedAt: 'now', opponents: [], won: true });
    await userStore.flush();
    rename.mockRestore();
    errors.mockRestore();
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'alice.json'), 'utf-8')).games).toEqual([]);
  });
});
