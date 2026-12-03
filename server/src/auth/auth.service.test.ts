import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { User } from '../types';

const users = new Map<string, User>();
vi.mock('../db/userStore', () => ({
  userStore: { byUsername: (name: string) => users.get(name.toLowerCase()) },
}));

import { authService, resolveJwtSecret, REMEMBER_TOKEN_EXPIRY_SECONDS, TOKEN_EXPIRY_SECONDS } from './auth.service';

function addUser(partial: Partial<User> & { username: string }): void {
  users.set(partial.username.toLowerCase(), {
    id: 'id-' + partial.username,
    displayName: partial.username,
    role: 'player',
    games: [],
    passwordHash: bcrypt.hashSync('secret1', 4),
    ...partial,
  });
}

function lifetimeOf(token: string): number {
  const decoded = jwt.decode(token) as { iat: number; exp: number };
  return decoded.exp - decoded.iat;
}

describe('authService.login', () => {
  beforeEach(() => users.clear());

  it('issues a 12h token by default', () => {
    addUser({ username: 'alice' });
    const result = authService.login('alice', 'secret1');
    expect(result).not.toBeNull();
    expect(lifetimeOf(result!.token)).toBe(TOKEN_EXPIRY_SECONDS);
    expect(TOKEN_EXPIRY_SECONDS).toBe(12 * 60 * 60);
  });

  it('issues a 30-day token when remember is true', () => {
    addUser({ username: 'alice' });
    const result = authService.login('alice', 'secret1', true);
    expect(lifetimeOf(result!.token)).toBe(REMEMBER_TOKEN_EXPIRY_SECONDS);
    expect(REMEMBER_TOKEN_EXPIRY_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it('rejects a wrong password', () => {
    addUser({ username: 'alice' });
    expect(authService.login('alice', 'nope')).toBeNull();
  });

  it('returns null (not throw) when the stored user has no passwordHash', () => {
    addUser({ username: 'broken', passwordHash: undefined as unknown as string });
    expect(() => authService.login('broken', 'secret1')).not.toThrow();
    expect(authService.login('broken', 'secret1')).toBeNull();
  });

  it('returns null for an invalid username without touching the store', () => {
    expect(authService.login('../../package', 'x')).toBeNull();
  });
});

describe('resolveJwtSecret', () => {
  it('uses JWT_SECRET when set', () => {
    expect(resolveJwtSecret({ JWT_SECRET: 'abc', NODE_ENV: 'production' })).toBe('abc');
  });

  it('falls back to the dev secret outside production', () => {
    expect(resolveJwtSecret({})).toBeTruthy();
    expect(resolveJwtSecret({ NODE_ENV: 'development' })).toBeTruthy();
  });

  it('refuses to run in production without JWT_SECRET', () => {
    expect(() => resolveJwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
  });
});
