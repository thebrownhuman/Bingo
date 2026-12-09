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
  it('writes to a temp file and renames it over the real one', () => {
    const rename = vi.spyOn(fs, 'renameSync');
    userStore.upsert(alice);
    expect(rename).toHaveBeenCalledTimes(1);
    const [from, to] = rename.mock.calls[0] as [string, string];
    expect(from).toMatch(/\.tmp$/);
    expect(path.resolve(to)).toBe(path.resolve(dir, 'alice.json'));
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    expect(userStore.byUsername('alice')).toEqual(alice);
    rename.mockRestore();
  });

  it('a failed write leaves the previous file intact and no temp file behind', () => {
    userStore.upsert(alice);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EIO');
    });
    expect(() => userStore.recordGame('id-alice', { roomCode: 'ABCD', playedAt: 'now', opponents: [], won: true })).toThrow('EIO');
    rename.mockRestore();
    expect(fs.readdirSync(dir)).toEqual(['alice.json']);
    expect(userStore.byUsername('alice')!.games).toEqual([]);
  });
});
