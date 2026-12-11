import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

vi.mock('./userStore', () => ({ userStore: { byUsername: () => undefined, upsert: async () => {} } }));

import { runSeed, SeedStore } from './seed';

function memoryStore(): SeedStore & { users: Map<string, User> } {
  const users = new Map<string, User>();
  return {
    users,
    byUsername: (name) => users.get(name),
    upsert: async (user) => void users.set(user.username, user),
  };
}

describe('seed', () => {
  it('refuses to run in production without --force', async () => {
    const store = memoryStore();
    await expect(runSeed([], { NODE_ENV: 'production' }, store, () => {})).rejects.toThrow(/production/);
    expect(store.users.size).toBe(0);
  });

  it('runs in production with --force', async () => {
    const store = memoryStore();
    await runSeed(['--force'], { NODE_ENV: 'production' }, store, () => {});
    expect(store.users.size).toBeGreaterThan(0);
  });

  it('uses passwords from env and never the old defaults', async () => {
    const store = memoryStore();
    await runSeed([], { SEED_ADMIN_PASSWORD: 'admin-from-env', SEED_PLAYER_PASSWORD: 'player-from-env' }, store, () => {});
    const admin = store.users.get('admin')!;
    const player = store.users.get('player1')!;
    expect(bcrypt.compareSync('admin-from-env', admin.passwordHash)).toBe(true);
    expect(bcrypt.compareSync('player-from-env', player.passwordHash)).toBe(true);
    expect(bcrypt.compareSync('admin123', admin.passwordHash)).toBe(false);
    expect(admin.tokenVersion).toBe(0);
  });

  it('generates a random password per account when env is unset and prints it once', async () => {
    const store = memoryStore();
    const lines: string[] = [];
    await runSeed([], {}, store, (line) => lines.push(line));
    const generated = lines.map((line) => /generated password: (\S+)/.exec(line)?.[1]).filter(Boolean) as string[];
    expect(generated).toHaveLength(store.users.size);
    expect(new Set(generated).size).toBe(generated.length);
    for (const password of generated) expect(password.length).toBeGreaterThanOrEqual(10);
    expect(bcrypt.compareSync('player123', store.users.get('player1')!.passwordHash)).toBe(false);
  });

  it('makes every seeded account change its password at first sign-in', async () => {
    for (const env of [{}, { SEED_ADMIN_PASSWORD: 'admin-from-env', SEED_PLAYER_PASSWORD: 'player-from-env' }]) {
      const store = memoryStore();
      await runSeed([], env, store, () => {});
      expect(store.users.get('admin')!.mustChangePassword).toBe(true);
      for (const user of store.users.values()) expect(user.mustChangePassword).toBe(true);
    }
  });

  it('rejects a weak password from env', async () => {
    await expect(runSeed([], { SEED_ADMIN_PASSWORD: 'admin123' }, memoryStore(), () => {})).rejects.toThrow(/SEED_ADMIN_PASSWORD/);
  });

  it('leaves existing accounts alone', async () => {
    const store = memoryStore();
    await runSeed([], {}, store, () => {});
    const before = store.users.get('admin')!.passwordHash;
    await runSeed([], {}, store, () => {});
    expect(store.users.get('admin')!.passwordHash).toBe(before);
  });
});
