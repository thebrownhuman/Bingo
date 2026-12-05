import { describe, expect, it } from 'vitest';
import { userStore } from './userStore';

describe('userStore path safety', () => {
  it('never resolves a traversal username to a file outside the players dir', () => {
    // data/players/../../package.json would be server/package.json
    expect(userStore.byUsername('../../package')).toBeUndefined();
    expect(userStore.byUsername('..\\..\\package')).toBeUndefined();
    expect(userStore.byUsername('../../tsconfig')).toBeUndefined();
  });

  it('refuses to write a user with an invalid username', () => {
    expect(() =>
      userStore.upsert({
        id: 'x',
        username: '../../evil',
        passwordHash: 'h',
        displayName: 'Evil',
        role: 'player',
        tokenVersion: 0,
        games: [],
      })
    ).toThrow();
  });
});

describe('userStore legacy files', () => {
  it('loads a file written before tokenVersion existed with tokenVersion 0', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { vi } = await import('vitest');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-legacy-'));
    const previous = process.env.BINGO_PLAYERS_DIR;
    process.env.BINGO_PLAYERS_DIR = dir;
    try {
      fs.writeFileSync(
        path.join(dir, 'oldtimer.json'),
        JSON.stringify({ id: 'id-old', username: 'oldtimer', passwordHash: 'h', displayName: 'Old', role: 'player', games: [] })
      );
      vi.resetModules();
      const { userStore: fresh } = await import('./userStore');
      expect(fresh.byUsername('oldtimer')!.tokenVersion).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.BINGO_PLAYERS_DIR;
      else process.env.BINGO_PLAYERS_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
