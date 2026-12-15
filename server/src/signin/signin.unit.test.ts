import { describe, expect, it } from 'vitest';
import { OneTimeStore } from './oneTimeStore';
import { cleanPasskeyName, signInMethodCount } from './passkeys';
import { DEV_PUBLIC_URL, signInConfig } from './signin.config';

describe('OneTimeStore', () => {
  it('gives each entry once, and nothing after it expires', () => {
    let now = 1_000;
    const store = new OneTimeStore<string>(5 * 60_000, 10, () => now);
    const a = store.put('a')!;
    const b = store.put('b')!;
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.take(a)).toBe('a');
    expect(store.take(a)).toBeUndefined();
    now += 5 * 60_000;
    expect(store.take(b)).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  it('refuses new entries when full of live ones, and makes room by pruning expired ones', () => {
    let now = 0;
    const store = new OneTimeStore<number>(1000, 2, () => now);
    expect(store.put(1)).not.toBeNull();
    expect(store.put(2)).not.toBeNull();
    expect(store.put(3)).toBeNull();
    now = 1000;
    expect(store.put(4)).not.toBeNull();
  });

  it('ignores handles that are not short strings', () => {
    const store = new OneTimeStore<number>(1000, 2);
    for (const bad of [undefined, null, 1, {}, 'x'.repeat(101)]) expect(store.take(bad)).toBeUndefined();
  });
});

describe('signInConfig', () => {
  it('derives origin, RP ID and redirect URI from PUBLIC_URL', () => {
    const cfg = signInConfig({
      PUBLIC_URL: 'https://bingo.shivanshmishra.in/bingo/',
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      NODE_ENV: 'production',
    });
    expect(cfg).toEqual({
      publicUrl: 'https://bingo.shivanshmishra.in/bingo',
      origin: 'https://bingo.shivanshmishra.in',
      rpId: 'bingo.shivanshmishra.in',
      passkeys: true,
      google: { clientId: 'id', clientSecret: 'secret', redirectUri: 'https://bingo.shivanshmishra.in/bingo/api/sign-in/google/callback' },
    });
  });

  it('is off in production without PUBLIC_URL, and defaults to the dev server elsewhere', () => {
    expect(signInConfig({ NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' })).toMatchObject({ passkeys: false, google: null });
    const dev = signInConfig({});
    expect(dev.publicUrl).toBe(DEV_PUBLIC_URL);
    expect(dev).toMatchObject({ rpId: 'localhost', origin: 'http://localhost:4200', passkeys: true, google: null });
  });

  it('needs both Google values, and https (or localhost) for either feature', () => {
    expect(signInConfig({ PUBLIC_URL: 'https://a.example', GOOGLE_CLIENT_ID: 'id' }).google).toBeNull();
    expect(signInConfig({ PUBLIC_URL: 'http://192.168.1.2:4011/bingo', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' })).toMatchObject({
      passkeys: false,
      google: null,
    });
    expect(signInConfig({ PUBLIC_URL: 'not a url' }).passkeys).toBe(false);
    expect(signInConfig({ PUBLIC_URL: 'javascript:alert(1)' }).passkeys).toBe(false);
    expect(signInConfig({ PUBLIC_URL: 'https://u:p@a.example/' }).passkeys).toBe(false);
  });

  it('takes WEBAUTHN_RP_ID only when it is the host or a parent domain of it', () => {
    expect(signInConfig({ PUBLIC_URL: 'https://bingo.example.com', WEBAUTHN_RP_ID: 'example.com' }).rpId).toBe('example.com');
    expect(signInConfig({ PUBLIC_URL: 'https://bingo.example.com', WEBAUTHN_RP_ID: 'evil.com' }).rpId).toBe('bingo.example.com');
    expect(signInConfig({ PUBLIC_URL: 'https://bingo.example.com', WEBAUTHN_RP_ID: 'com' }).rpId).toBe('bingo.example.com');
  });
});

describe('passkey names and method counts', () => {
  it('tidies names', () => {
    expect(cleanPasskeyName('  My\tphone\u200b ')).toBe('My phone');
    expect(cleanPasskeyName('\u0000')).toBeNull();
    expect(cleanPasskeyName(42)).toBeNull();
    expect(cleanPasskeyName('🔑'.repeat(50))).toBe('🔑'.repeat(40));
  });

  it('counts the password, each passkey and Google', () => {
    const passkey = { id: 'a', publicKey: 'b', counter: 0, name: 'n', createdAt: 0 };
    expect(signInMethodCount({ passwordHash: 'h' })).toBe(1);
    expect(signInMethodCount({ passwordHash: '', passkeys: [passkey, { ...passkey, id: 'c' }] })).toBe(2);
    expect(signInMethodCount({ passwordHash: 'h', google: { sub: 's', linkedAt: 0 } })).toBe(2);
  });
});
