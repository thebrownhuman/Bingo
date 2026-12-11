import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import type { User } from '../types';

const users = new Map<string, User>();
vi.mock('../db/userStore', () => ({
  userStore: { byUsername: (name: string) => users.get(name.toLowerCase()) },
}));

import { authService, derivedTokenKey, resolveJwtSecret } from '../auth/auth.service';
import { cleanGuestName, isGuestId, newGuestId, sameDisplayName } from './guest.identity';
import { GUEST_TOKEN_EXPIRY_SECONDS, GuestPass, guestTokens } from './guest.token';

const secret = resolveJwtSecret(process.env, () => {});

const PASS: GuestPass = { guestId: newGuestId(), displayName: 'Visitor', roomCode: 'ABCD', roomCreatedAt: 1_700_000_000_000 };

afterEach(() => {
  vi.useRealTimers();
  users.clear();
});

describe('guest identity', () => {
  it('guest ids carry the guest- prefix and never look like account ids', () => {
    const id = newGuestId();
    expect(isGuestId(id)).toBe(true);
    expect(isGuestId('3f2a9c1e-0000-4000-8000-000000000000')).toBe(false);
    expect(isGuestId(undefined)).toBe(false);
    expect(isGuestId(42)).toBe(false);
  });

  it('cleans names: trims and collapses spaces', () => {
    expect(cleanGuestName('  Mary   Ann ')).toBe('Mary Ann');
    expect(cleanGuestName("O'Neil")).toBe("O'Neil");
    expect(cleanGuestName('al_x.y-z9')).toBe('al_x.y-z9');
  });

  it.each([
    ['too short', 'a'],
    ['too long', 'x'.repeat(21)],
    ['empty', '   '],
    ['leading punctuation', '-dash'],
    ['markup', '<b>hi</b>'],
    ['non-ASCII look-alike', 'Аlice'], // Cyrillic А
    ['emoji', 'cool 😎'],
    ['control characters', 'ab\u0000cd'],
    ['not a string', 123],
    ['huge input', 'a'.repeat(5000)],
  ])('refuses a bad name: %s', (_label, raw) => {
    expect(cleanGuestName(raw)).toBeNull();
  });

  it('compares display names ignoring case and spacing', () => {
    expect(sameDisplayName('Ana', ' ANA ')).toBe(true);
    expect(sameDisplayName('Mary Ann', 'mary   ann')).toBe(true);
    expect(sameDisplayName('Ana', 'Anna')).toBe(false);
  });
});

describe('guest pass tokens', () => {
  it('round-trips a pass', () => {
    const { token, expiresAt } = guestTokens.issue(PASS);
    expect(guestTokens.verify(token)).toEqual(PASS);
    expect(expiresAt).toBeGreaterThan(Date.now());
  });

  it('lasts four hours, then stops working', () => {
    vi.useFakeTimers();
    const { token, expiresAt } = guestTokens.issue(PASS);
    expect(GUEST_TOKEN_EXPIRY_SECONDS).toBe(4 * 60 * 60);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(GUEST_TOKEN_EXPIRY_SECONDS * 1000);
    vi.advanceTimersByTime(GUEST_TOKEN_EXPIRY_SECONDS * 1000 - 5_000);
    expect(guestTokens.verify(token)).not.toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(guestTokens.verify(token)).toBeNull();
  });

  it('is never accepted as an account token', () => {
    users.set('visitor', {
      id: PASS.guestId,
      username: 'visitor',
      passwordHash: 'x',
      displayName: 'Visitor',
      role: 'admin',
      tokenVersion: 0,
      mustChangePassword: false,
      games: [],
    });
    const { token } = guestTokens.issue(PASS);
    expect(authService.verify(token)).toBeNull();
    expect(authService.authenticate(token).ok).toBe(false);
  });

  it('an account token is never accepted as a guest pass', () => {
    const account = jwt.sign({ userId: 'u1', username: 'alice', tv: 0 }, secret, { algorithm: 'HS256' });
    expect(guestTokens.verify(account)).toBeNull();
  });

  it('a token with guest-shaped claims signed with the account secret is refused by both checks', () => {
    const forged = jwt.sign(
      { typ: 'guest', gid: PASS.guestId, name: 'Visitor', room: 'ABCD', rc: 1, userId: 'u1', username: 'alice', tv: 0 },
      secret,
      { algorithm: 'HS256', audience: 'bingo-guest', expiresIn: 60 }
    );
    expect(guestTokens.verify(forged)).toBeNull();
    expect(authService.verify(forged)).toBeNull();
  });

  it('refuses a pass signed with the right key but the wrong audience or bad claims', () => {
    const key = derivedTokenKey('guest-pass/v1');
    const sign = (claims: object, audience = 'bingo-guest') => jwt.sign(claims, key, { algorithm: 'HS256', audience, expiresIn: 60 });
    const good = { typ: 'guest', gid: PASS.guestId, name: 'Visitor', room: 'ABCD', rc: 1 };
    expect(guestTokens.verify(sign(good))).not.toBeNull();
    expect(guestTokens.verify(sign(good, 'something-else'))).toBeNull();
    expect(guestTokens.verify(sign({ ...good, typ: 'account' }))).toBeNull();
    expect(guestTokens.verify(sign({ ...good, gid: 'not-a-guest-id' }))).toBeNull();
    expect(guestTokens.verify(sign({ ...good, name: '<script>' }))).toBeNull();
    expect(guestTokens.verify(sign({ ...good, room: 'nope!' }))).toBeNull();
    expect(guestTokens.verify(sign({ ...good, rc: 'yesterday' }))).toBeNull();
  });

  it('refuses tampered, unsigned and junk tokens', () => {
    const { token } = guestTokens.issue(PASS);
    const [head, body, sig] = token.split('.');
    const otherBody = Buffer.from(JSON.stringify({ ...jwt.decode(token) as object, room: 'ZZZZ' })).toString('base64url');
    expect(guestTokens.verify(`${head}.${otherBody}.${sig}`)).toBeNull();
    const none = jwt.sign({ typ: 'guest', gid: PASS.guestId, name: 'Visitor', room: 'ABCD', rc: 1 }, '', { algorithm: 'none' as jwt.Algorithm });
    expect(guestTokens.verify(none)).toBeNull();
    expect(guestTokens.verify('junk')).toBeNull();
    expect(guestTokens.verify(undefined)).toBeNull();
    expect(guestTokens.verify('a'.repeat(5000))).toBeNull();
    expect(body).toBeTruthy();
  });
});
