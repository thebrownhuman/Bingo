import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { User } from '../types';

const users = new Map<string, User>();
const byUsername = vi.fn((name: string) => users.get(name.toLowerCase()));
vi.mock('../db/userStore', () => ({
  userStore: { byUsername: (name: string) => byUsername(name) },
}));

import {
  authService,
  resolveJwtSecret,
  MIN_JWT_SECRET_BYTES,
  REMEMBER_TOKEN_EXPIRY_SECONDS,
  TOKEN_EXPIRY_SECONDS,
} from './auth.service';
import { passwordHasher } from './passwordHasher';

const secret = resolveJwtSecret(process.env, () => {});

function addUser(partial: Partial<User> & { username: string }): User {
  const user: User = {
    id: 'id-' + partial.username,
    displayName: partial.username,
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
    passwordHash: bcrypt.hashSync('secret1', 4),
    ...partial,
  };
  users.set(partial.username.toLowerCase(), user);
  return user;
}

function lifetimeOf(token: string): number {
  const decoded = jwt.decode(token) as { iat: number; exp: number };
  return decoded.exp - decoded.iat;
}

beforeEach(() => {
  users.clear();
  byUsername.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('authService.login', () => {
  it('issues a 12h token by default', async () => {
    addUser({ username: 'alice' });
    const result = await authService.login('alice', 'secret1');
    expect(result).not.toBeNull();
    expect(lifetimeOf(result!.token)).toBe(TOKEN_EXPIRY_SECONDS);
    expect(TOKEN_EXPIRY_SECONDS).toBe(12 * 60 * 60);
  });

  it('issues a 30-day token when remember is true', async () => {
    addUser({ username: 'alice' });
    const result = await authService.login('alice', 'secret1', true);
    expect(lifetimeOf(result!.token)).toBe(REMEMBER_TOKEN_EXPIRY_SECONDS);
    expect(REMEMBER_TOKEN_EXPIRY_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(authService.isRememberToken(result!.token)).toBe(true);
  });

  it('puts userId, username and tv in the token, signed HS256, without role', async () => {
    addUser({ username: 'alice', tokenVersion: 3, role: 'admin' });
    const result = await authService.login('alice', 'secret1');
    const decoded = jwt.decode(result!.token, { complete: true }) as { header: { alg: string }; payload: Record<string, unknown> };
    expect(decoded.header.alg).toBe('HS256');
    expect(decoded.payload).toMatchObject({ userId: 'id-alice', username: 'alice', tv: 3 });
    expect(decoded.payload.role).toBeUndefined();
    expect(result!.user.role).toBe('admin');
  });

  it('returns mustChangePassword with the user', async () => {
    addUser({ username: 'alice' });
    addUser({ username: 'newbie', mustChangePassword: true });
    expect((await authService.login('alice', 'secret1'))!.user.mustChangePassword).toBe(false);
    expect((await authService.login('newbie', 'secret1'))!.user.mustChangePassword).toBe(true);
  });

  it('rejects a wrong password', async () => {
    addUser({ username: 'alice' });
    expect(await authService.login('alice', 'nope')).toBeNull();
  });

  it('returns null (not throw) when the stored user has no passwordHash', async () => {
    addUser({ username: 'broken', passwordHash: undefined as unknown as string });
    await expect(authService.login('broken', 'secret1')).resolves.toBeNull();
  });

  it('returns null for an invalid username without touching the store', async () => {
    expect(await authService.login('../../package', 'x')).toBeNull();
    expect(byUsername).not.toHaveBeenCalled();
  });

  it('still runs one bcrypt compare, against a dummy hash, for an unknown username', async () => {
    const compare = vi.spyOn(passwordHasher, 'compare');
    expect(await authService.login('nobody', 'whatever')).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    const [password, hash] = compare.mock.calls[0] as unknown as [string, string];
    expect(password).toBe('whatever');
    expect(hash).toMatch(/^\$2[aby]\$10\$/);
  });

  it('runs the dummy compare for an invalid username too', async () => {
    const compare = vi.spyOn(passwordHasher, 'compare');
    expect(await authService.login('../../package', 'x')).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it('never runs bcrypt on the main thread: compares go to the worker pool', async () => {
    const compareSync = vi.spyOn(bcrypt, 'compareSync');
    const compareAsync = vi.spyOn(bcrypt, 'compare');
    const pooled = vi.spyOn(passwordHasher, 'compare');
    addUser({ username: 'alice' });
    expect(await authService.login('alice', 'secret1')).not.toBeNull();
    expect(await authService.login('nobody', 'secret1')).toBeNull();
    expect(compareSync).not.toHaveBeenCalled();
    expect(compareAsync).not.toHaveBeenCalled();
    expect(pooled).toHaveBeenCalledTimes(2);
  });
});

describe('authService.authenticate', () => {
  it('accepts a fresh token and loads role and displayName from the store', async () => {
    const user = addUser({ username: 'alice' });
    const { token } = (await authService.login('alice', 'secret1'))!;
    user.role = 'admin';
    user.displayName = 'Renamed';
    const result = authService.authenticate(token);
    expect(result).toEqual({
      ok: true,
      tokenVersion: 0,
      user: { userId: 'id-alice', username: 'alice', displayName: 'Renamed', role: 'admin', mustChangePassword: false },
    });
  });

  it('ignores a role claim stuffed into the token', () => {
    addUser({ username: 'alice' });
    const token = jwt.sign({ userId: 'id-alice', username: 'alice', tv: 0, role: 'super_admin' }, secret, { algorithm: 'HS256' });
    const result = authService.authenticate(token);
    expect(result.ok && result.user.role).toBe('player');
  });

  it('refuses a token once tokenVersion moves on', async () => {
    const user = addUser({ username: 'alice' });
    const { token } = (await authService.login('alice', 'secret1'))!;
    user.tokenVersion = 1;
    expect(authService.authenticate(token)).toEqual({ ok: false, reason: 'revoked' });
    const fresh = authService.issueToken(user);
    expect(authService.authenticate(fresh).ok).toBe(true);
  });

  it('refuses a token whose user was deleted, or recreated under a new id', async () => {
    addUser({ username: 'alice' });
    const { token } = (await authService.login('alice', 'secret1'))!;
    users.clear();
    expect(authService.authenticate(token)).toEqual({ ok: false, reason: 'revoked' });
    addUser({ username: 'alice', id: 'id-other' });
    expect(authService.authenticate(token)).toEqual({ ok: false, reason: 'revoked' });
  });

  it('accepts a pre-upgrade token without tv while tokenVersion is still 0', () => {
    addUser({ username: 'alice' });
    const legacy = jwt.sign({ userId: 'id-alice', username: 'alice', displayName: 'alice', role: 'player' }, secret);
    expect(authService.authenticate(legacy).ok).toBe(true);
  });

  it('refuses tokens signed with another algorithm or none', () => {
    addUser({ username: 'alice' });
    const hs512 = jwt.sign({ userId: 'id-alice', username: 'alice', tv: 0 }, secret, { algorithm: 'HS512' });
    expect(authService.authenticate(hs512)).toEqual({ ok: false, reason: 'invalid' });
    const unsigned = jwt.sign({ userId: 'id-alice', username: 'alice', tv: 0 }, '', { algorithm: 'none' });
    expect(authService.authenticate(unsigned)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses garbage', () => {
    expect(authService.authenticate('not-a-jwt')).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('resolveJwtSecret', () => {
  const strong = 'x'.repeat(MIN_JWT_SECRET_BYTES);

  it('uses JWT_SECRET when set', () => {
    expect(resolveJwtSecret({ JWT_SECRET: strong, NODE_ENV: 'production' })).toBe(strong);
  });

  it('falls back to a dev secret of at least 32 bytes outside production', () => {
    expect(Buffer.byteLength(resolveJwtSecret({}))).toBeGreaterThanOrEqual(MIN_JWT_SECRET_BYTES);
    expect(resolveJwtSecret({ NODE_ENV: 'development' })).toBeTruthy();
  });

  it('refuses to run in production without JWT_SECRET', () => {
    expect(() => resolveJwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
  });

  it('refuses a secret shorter than 32 bytes in production', () => {
    expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(31) })).toThrow(/32 bytes/);
  });

  it('only warns about a short secret outside production', () => {
    const warn = vi.fn();
    expect(resolveJwtSecret({ JWT_SECRET: 'short' }, warn)).toBe('short');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/32 bytes/));
  });
});
