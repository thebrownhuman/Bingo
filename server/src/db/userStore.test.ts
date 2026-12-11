import { describe, expect, it } from 'vitest';
import { userStore } from './userStore';

describe('userStore path safety', () => {
  it('never resolves a traversal username to a file outside the players dir', () => {
    // data/players/../../package.json would be server/package.json
    expect(userStore.byUsername('../../package')).toBeUndefined();
    expect(userStore.byUsername('..\\..\\package')).toBeUndefined();
    expect(userStore.byUsername('../../tsconfig')).toBeUndefined();
  });

  it('refuses to write a user with an invalid username', async () => {
    await expect(
      userStore.upsert({
        id: 'x',
        username: '../../evil',
        passwordHash: 'h',
        displayName: 'Evil',
        role: 'player',
        tokenVersion: 0,
        mustChangePassword: false,
        games: [],
      })
    ).rejects.toThrow();
  });
});

describe('userStore legacy files', () => {
  it('keeps a stored mustChangePassword: true and reads anything else as false', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { vi } = await import('vitest');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-flag-'));
    const previous = process.env.BINGO_PLAYERS_DIR;
    process.env.BINGO_PLAYERS_DIR = dir;
    const base = { passwordHash: 'h', displayName: 'X', role: 'player', tokenVersion: 0, games: [] };
    try {
      fs.writeFileSync(path.join(dir, 'flagged.json'), JSON.stringify({ ...base, id: 'id-1', username: 'flagged', mustChangePassword: true }));
      fs.writeFileSync(path.join(dir, 'odd.json'), JSON.stringify({ ...base, id: 'id-2', username: 'odd', mustChangePassword: 'yes' }));
      vi.resetModules();
      const { userStore: fresh } = await import('./userStore');
      expect(fresh.byUsername('flagged')!.mustChangePassword).toBe(true);
      expect(fresh.byUsername('odd')!.mustChangePassword).toBe(false);
      // A save writes the flag out, so it survives the next read.
      await fresh.upsert({ ...fresh.byUsername('odd')!, mustChangePassword: true });
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'odd.json'), 'utf-8')).mustChangePassword).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.BINGO_PLAYERS_DIR;
      else process.env.BINGO_PLAYERS_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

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
      expect(fresh.byUsername('oldtimer')!.mustChangePassword).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.BINGO_PLAYERS_DIR;
      else process.env.BINGO_PLAYERS_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
