import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash, generateKeyPairSync, randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';
import { SoftAuthenticator } from './softAuthenticator.testkit';

/**
 * Passkey and Google sign-in against the real HTTP server and file-backed
 * store (temp dir). Passkeys use a software authenticator that makes real
 * signatures; Google is a fake provider (token endpoint + JWKS) behind the
 * module's swappable transport, signing ID tokens with its own RSA key.
 */

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;
type Auth = typeof import('../auth/auth.service').authService;
type GoogleModule = typeof import('./google');

const PUBLIC_URL = 'https://bingo.example.test/bingo';
const ORIGIN = 'https://bingo.example.test';
const RP_ID = 'bingo.example.test';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-only-client-secret';

let dir: string;
let app: App;
let userStore: Store;
let authService: Auth;
let google: GoogleModule;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;
const savedEnv = { ...process.env };

// ---- Fake Google ------------------------------------------------------------------------

const googleKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const GOOGLE_KID = 'test-kid-1';
const pendingCodes = new Map<string, { claims: Record<string, unknown>; challenge: string; signWith?: typeof strangerKeys }>();
const tokenRequests: URLSearchParams[] = [];

async function fakeGoogle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url === google.GOOGLE_PROVIDER.jwksUri) {
    const jwk = googleKeys.publicKey.export({ format: 'jwk' });
    return Response.json({ keys: [{ ...jwk, kid: GOOGLE_KID, use: 'sig', alg: 'RS256' }] });
  }
  if (url === google.GOOGLE_PROVIDER.tokenEndpoint) {
    const form = new URLSearchParams(String(init?.body ?? ''));
    tokenRequests.push(form);
    const entry = pendingCodes.get(form.get('code') ?? '');
    pendingCodes.delete(form.get('code') ?? '');
    if (
      !entry ||
      form.get('grant_type') !== 'authorization_code' ||
      form.get('client_id') !== CLIENT_ID ||
      form.get('client_secret') !== CLIENT_SECRET ||
      form.get('redirect_uri') !== `${PUBLIC_URL}/api/sign-in/google/callback`
    ) {
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    // PKCE: the verifier must hash to the challenge sent in the authorization request.
    const verifier = form.get('code_verifier') ?? '';
    if (createHash('sha256').update(verifier).digest('base64url') !== entry.challenge) {
      return Response.json({ error: 'invalid_grant', error_description: 'PKCE' }, { status: 400 });
    }
    const key = (entry.signWith ?? googleKeys).privateKey;
    const idToken = jwt.sign(entry.claims, key, { algorithm: 'RS256', keyid: GOOGLE_KID, noTimestamp: true });
    return Response.json({ id_token: idToken, access_token: 'unused', token_type: 'Bearer' });
  }
  return new Response('not found', { status: 404 });
}

/** The player at Google: approves the request in `authUrl` as `sub`, returning what Google sends back to the callback. */
function googleApproves(
  authUrl: string,
  sub: string,
  options: { claims?: Record<string, unknown>; signWith?: typeof strangerKeys } = {}
): { state: string; code: string } {
  const params = new URL(authUrl).searchParams;
  const now = Math.floor(Date.now() / 1000);
  const code = randomUUID();
  pendingCodes.set(code, {
    challenge: params.get('code_challenge') ?? '',
    signWith: options.signWith,
    claims: {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      azp: CLIENT_ID,
      sub,
      email: `${sub}@gmail.example`,
      email_verified: true,
      nonce: params.get('nonce'),
      iat: now,
      exp: now + 3600,
      ...options.claims,
    },
  });
  return { state: params.get('state') ?? '', code };
}

// ---- Server ---------------------------------------------------------------------------------

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-signin-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  ({ authService } = await import('../auth/auth.service'));
  google = await import('./google');
  google.setGoogleTransport(fakeGoogle as typeof fetch);
  server = await app.startServer(0, { allowedOrigins: [] });
  base = `http://127.0.0.1:${server.port}`;
});

beforeEach(() => {
  process.env.PUBLIC_URL = PUBLIC_URL;
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
  delete process.env.WEBAUTHN_RP_ID;
  // A fresh client IP per test, so rate-limit state never leaks between tests.
  ipSeq += 1;
  ip = `203.0.113.${ipSeq}`;
});

afterAll(async () => {
  google.setGoogleTransport(null);
  await server.close();
  for (const key of ['PUBLIC_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'BINGO_PLAYERS_DIR', 'WEBAUTHN_RP_ID']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

let ipSeq = 0;
let ip = '203.0.113.0';
let userSeq = 0;

async function createUser(options: { mustChangePassword?: boolean; passwordHash?: string } = {}): Promise<User> {
  userSeq += 1;
  const username = `signin${userSeq}`;
  const user: User = {
    id: randomUUID(),
    username,
    passwordHash: options.passwordHash ?? '$2a$04$abcdefghijklmnopqrstuuJ9pZ1lQy0u2a3Z8n5yYvYb1Xv8m7G6S',
    displayName: `Player ${userSeq}`,
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: options.mustChangePassword ?? false,
    games: [],
  };
  return userStore.upsert(user);
}

const tokenFor = (user: User) => authService.issueToken(userStore.byId(user.id)!);

interface Reply {
  status: number;
  headers: Headers;
  body: any;
}

async function request(method: string, url: string, { token, body }: { token?: string; body?: unknown } = {}): Promise<Reply> {
  const res = await fetch(`${base}${url}`, {
    method,
    redirect: 'manual',
    headers: {
      'X-Forwarded-For': ip,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

// ---- Passkey helpers ---------------------------------------------------------------------

async function addPasskey(token: string, authenticator: SoftAuthenticator, name = 'My phone'): Promise<Reply> {
  const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
  expect(begin.status).toBe(200);
  const response = authenticator.register(begin.body.options);
  return request('POST', '/api/sign-in/passkeys', { token, body: { attemptId: begin.body.attemptId, response, name } });
}

async function passkeyOptions(): Promise<{ attemptId: string; options: { challenge: string; rpId: string } }> {
  const begin = await request('POST', '/api/sign-in/passkey/options');
  expect(begin.status).toBe(200);
  return begin.body;
}

async function signInWithPasskey(authenticator: SoftAuthenticator, overrides = {}, remember = false): Promise<Reply> {
  const { attemptId, options } = await passkeyOptions();
  const response = authenticator.authenticate(options, overrides);
  return request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response, remember } });
}

async function userWithPasskey(options: { backedUp?: boolean; counterStep?: number } = {}) {
  const user = await createUser();
  const authenticator = new SoftAuthenticator(ORIGIN, options);
  const added = await addPasskey(tokenFor(user), authenticator);
  expect(added.status).toBe(201);
  return { user, authenticator, passkeyId: added.body.passkey.id as string };
}

// ---- Tests ---------------------------------------------------------------------------------

describe('sign-in methods', () => {
  it('reports passkeys and Google as on when configured', async () => {
    const res = await request('GET', '/api/sign-in/methods');
    expect(res.body).toEqual({ passkeys: true, google: true });
  });

  it('hides Google when the client id or secret is missing, and refuses its routes', async () => {
    delete process.env.GOOGLE_CLIENT_SECRET;
    expect((await request('GET', '/api/sign-in/methods')).body).toEqual({ passkeys: true, google: false });
    const start = await request('POST', '/api/sign-in/google/start', { body: {} });
    expect(start.status).toBe(404);
    expect((await request('GET', '/api/sign-in/google/callback?state=x&code=y')).status).toBe(404);
  });

  it('turns passkeys off for a plain-http public URL that is not localhost', async () => {
    process.env.PUBLIC_URL = 'http://192.168.1.20:4011/bingo';
    expect((await request('GET', '/api/sign-in/methods')).body).toEqual({ passkeys: false, google: false });
    expect((await request('POST', '/api/sign-in/passkey/options')).status).toBe(404);
  });
});

describe('passkeys: add and sign in', () => {
  it('registers a passkey and signs in with it, with no username, issuing a normal session token', async () => {
    const { user, authenticator } = await userWithPasskey();
    const res = await signInWithPasskey(authenticator);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ userId: user.id, username: user.username, mustChangePassword: false });
    // The token works like a password sign-in's: same claims, same check.
    expect(authService.authenticate(res.body.token)).toMatchObject({ ok: true, user: { userId: user.id } });
    expect(authService.isRememberToken(res.body.token)).toBe(false);
    const me = await request('GET', '/api/sign-in/me', { token: res.body.token });
    expect(me.status).toBe(200);
    expect(me.body.passkeys).toHaveLength(1);
    expect(me.body.passkeys[0]).toMatchObject({ name: 'My phone', backedUp: false });
    expect(me.body.passkeys[0].lastUsedAt).toEqual(expect.any(Number));
  });

  it('honours "remember me" with the long-lived token', async () => {
    const { authenticator } = await userWithPasskey();
    const res = await signInWithPasskey(authenticator, {}, true);
    expect(res.status).toBe(200);
    expect(authService.isRememberToken(res.body.token)).toBe(true);
  });

  it('stores only the public key and metadata, and never shows the key in the list', async () => {
    const { user } = await userWithPasskey({ backedUp: true });
    const stored = userStore.byId(user.id)!.passkeys!;
    expect(Object.keys(stored[0]).sort()).toEqual(['backedUp', 'counter', 'createdAt', 'id', 'name', 'publicKey', 'transports']);
    const me = await request('GET', '/api/sign-in/me', { token: tokenFor(user) });
    expect(me.body.passkeys[0]).not.toHaveProperty('publicKey');
    expect(me.body.passkeys[0].backedUp).toBe(true);
    // On disk too: one JSON file per player.
    const file = fs.readFileSync(path.join(dir, `${user.username}.json`), 'utf-8');
    expect(JSON.parse(file).passkeys[0].id).toBe(stored[0].id);
  });

  it('keeps several passkeys and refuses the same authenticator twice', async () => {
    const { user, authenticator } = await userWithPasskey();
    const token = tokenFor(user);
    expect((await addPasskey(token, new SoftAuthenticator(ORIGIN), 'Laptop')).status).toBe(201);
    const again = await addPasskey(token, authenticator, 'Again');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('passkey_exists');
    // The options listed the existing passkeys so the browser can say so first.
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    expect(begin.body.options.excludeCredentials).toHaveLength(2);
    expect(begin.body.options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(begin.body.options.rp).toEqual({ id: RP_ID, name: 'Bingo Party' });
  });

  it('refuses a passkey another account already registered', async () => {
    const { authenticator } = await userWithPasskey();
    const other = await createUser();
    const res = await addPasskey(tokenFor(other), authenticator);
    expect(res.status).toBe(409);
  });

  it('needs a name, tidied and capped', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    const response = new SoftAuthenticator(ORIGIN).register(begin.body.options);
    const blank = await request('POST', '/api/sign-in/passkeys', { token, body: { attemptId: begin.body.attemptId, response, name: ' \u0000 ' } });
    expect(blank.status).toBe(400);
    // The blank name did not use the attempt up.
    const long = await request('POST', '/api/sign-in/passkeys', {
      token,
      body: { attemptId: begin.body.attemptId, response, name: `  Phone‮\n${'x'.repeat(80)}` },
    });
    expect(long.status).toBe(201);
    expect(long.body.passkey.name).toBe(`Phone ${'x'.repeat(34)}`);
  });

  it('refuses to add a passkey without a session or while a password change is required', async () => {
    expect((await request('POST', '/api/sign-in/passkeys/options')).status).toBe(401);
    const forced = await createUser({ mustChangePassword: true });
    const res = await request('POST', '/api/sign-in/passkeys/options', { token: tokenFor(forced) });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('password_change_required');
  });

  it('caps the number of passkeys', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    for (let i = 0; i < 10; i += 1) expect((await addPasskey(token, new SoftAuthenticator(ORIGIN), `Key ${i}`)).status).toBe(201);
    const res = await request('POST', '/api/sign-in/passkeys/options', { token });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('too_many_passkeys');
  });
});

describe('passkeys: refusals', () => {
  it('refuses a replayed challenge (the same attempt twice)', async () => {
    const { authenticator } = await userWithPasskey();
    const { attemptId, options } = await passkeyOptions();
    const first = await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response: authenticator.authenticate(options) } });
    expect(first.status).toBe(200);
    // A fresh, validly signed response for the same challenge: the attempt is gone.
    const replay = await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response: authenticator.authenticate(options) } });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe('challenge_expired');
  });

  it('refuses a response signed over a different challenge', async () => {
    const { authenticator } = await userWithPasskey();
    const old = await passkeyOptions();
    const { attemptId } = await passkeyOptions();
    const res = await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response: authenticator.authenticate(old.options) } });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('passkey_invalid');
  });

  it('refuses a registration attempt used twice', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    const body = { attemptId: begin.body.attemptId, response: new SoftAuthenticator(ORIGIN).register(begin.body.options), name: 'A' };
    expect((await request('POST', '/api/sign-in/passkeys', { token, body })).status).toBe(201);
    body.response = new SoftAuthenticator(ORIGIN).register(begin.body.options);
    const replay = await request('POST', '/api/sign-in/passkeys', { token, body });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe('challenge_expired');
  });

  it('refuses a registration attempt from another account', async () => {
    const alice = await createUser();
    const bob = await createUser();
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token: tokenFor(alice) });
    const response = new SoftAuthenticator(ORIGIN).register(begin.body.options);
    const res = await request('POST', '/api/sign-in/passkeys', { token: tokenFor(bob), body: { attemptId: begin.body.attemptId, response, name: 'x' } });
    expect(res.status).toBe(400);
    expect(userStore.byId(bob.id)!.passkeys).toBeUndefined();
  });

  it('refuses a wrong origin, at sign-in and when adding', async () => {
    const { authenticator } = await userWithPasskey();
    const res = await signInWithPasskey(authenticator, { origin: 'https://evil.example' });
    expect(res.status).toBe(401);
    const user = await createUser();
    const token = tokenFor(user);
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    const response = new SoftAuthenticator('https://evil.example').register(begin.body.options);
    const add = await request('POST', '/api/sign-in/passkeys', { token, body: { attemptId: begin.body.attemptId, response, name: 'x' } });
    expect(add.status).toBe(401);
    expect(userStore.byId(user.id)!.passkeys).toBeUndefined();
  });

  it('refuses a wrong RP ID, at sign-in and when adding', async () => {
    const { authenticator } = await userWithPasskey();
    expect((await signInWithPasskey(authenticator, { rpId: 'evil.example' })).status).toBe(401);
    const user = await createUser();
    const token = tokenFor(user);
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    const response = new SoftAuthenticator(ORIGIN).register(begin.body.options, { rpId: 'evil.example' });
    expect((await request('POST', '/api/sign-in/passkeys', { token, body: { attemptId: begin.body.attemptId, response, name: 'x' } })).status).toBe(401);
  });

  it('takes the RP ID and origin from config, never from request headers', async () => {
    const { authenticator } = await userWithPasskey();
    const { attemptId, options } = await passkeyOptions();
    expect(options.rpId).toBe(RP_ID);
    const response = authenticator.authenticate(options, { origin: base });
    const res = await fetch(`${base}/api/sign-in/passkey/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, Origin: base, Host: '127.0.0.1' },
      body: JSON.stringify({ attemptId, response }),
    });
    expect(res.status).toBe(401);
  });

  it('refuses a counter that goes backwards or stays put', async () => {
    const { user, authenticator, passkeyId } = await userWithPasskey();
    expect((await signInWithPasskey(authenticator)).status).toBe(200);
    expect((await signInWithPasskey(authenticator)).status).toBe(200);
    expect(userStore.byId(user.id)!.passkeys!.find((p) => p.id === passkeyId)!.counter).toBe(2);
    const rollback = await signInWithPasskey(authenticator, { counter: 1 });
    expect(rollback.status).toBe(401);
    const same = await signInWithPasskey(authenticator, { counter: 2 });
    expect(same.status).toBe(401);
    expect(userStore.byId(user.id)!.passkeys![0].counter).toBe(2);
    expect((await signInWithPasskey(authenticator, { counter: 7 })).status).toBe(200);
  });

  it('accepts authenticators that keep no counter (always 0)', async () => {
    const { authenticator } = await userWithPasskey({ counterStep: 0 });
    expect((await signInWithPasskey(authenticator)).status).toBe(200);
    expect((await signInWithPasskey(authenticator)).status).toBe(200);
  });

  it('requires user verification', async () => {
    const { authenticator } = await userWithPasskey();
    expect((await signInWithPasskey(authenticator, { userVerified: false })).status).toBe(401);
    const user = await createUser();
    const token = tokenFor(user);
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token });
    const response = new SoftAuthenticator(ORIGIN).register(begin.body.options, { userVerified: false });
    expect((await request('POST', '/api/sign-in/passkeys', { token, body: { attemptId: begin.body.attemptId, response, name: 'x' } })).status).toBe(401);
  });

  it('refuses an unknown passkey with a pointer to the profile', async () => {
    const res = await signInWithPasskey(new SoftAuthenticator(ORIGIN));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unknown_passkey');
    expect(res.body.error.message).toMatch(/password/);
  });

  it('refuses a user handle that is not the account', async () => {
    const { authenticator } = await userWithPasskey();
    const other = await createUser();
    const res = await signInWithPasskey(authenticator, { userHandle: Buffer.from(other.id).toString('base64url') });
    expect(res.status).toBe(401);
  });

  it('refuses junk without crashing', async () => {
    const { attemptId } = await passkeyOptions();
    for (const response of [null, 'x', { id: 'a' }, { id: 'a', rawId: 'a', type: 'public-key', response: { clientDataJSON: '!!' } }]) {
      const res = await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response } });
      expect([400, 401]).toContain(res.status);
    }
    expect((await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId: { $ne: 1 }, response: {} } })).status).toBe(400);
  });

  it('rate-limits failed passkey sign-ins per IP', async () => {
    const stranger = new SoftAuthenticator(ORIGIN);
    for (let i = 0; i < 10; i += 1) expect((await signInWithPasskey(stranger)).status).toBe(401);
    const { attemptId } = await passkeyOptions();
    const blocked = await request('POST', '/api/sign-in/passkey/verify', { body: { attemptId, response: {} } });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('rate-limits challenges handed out per IP', async () => {
    let status = 200;
    let count = 0;
    while (status === 200 && count < 500) {
      status = (await request('POST', '/api/sign-in/passkey/options')).status;
      count += 1;
    }
    expect(status).toBe(429);
    expect(count).toBe(121);
  });
});

describe('passkeys: sessions and the forced password change', () => {
  it('still requires the password change after a passkey sign-in', async () => {
    const { user, authenticator } = await userWithPasskey();
    await userStore.upsert({ ...userStore.byId(user.id)!, mustChangePassword: true });
    const res = await signInWithPasskey(authenticator);
    expect(res.status).toBe(200);
    expect(res.body.user.mustChangePassword).toBe(true);
    // Every other route stays closed to that session until the password is changed.
    const me = await request('GET', '/api/sign-in/me', { token: res.body.token });
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('password_change_required');
    const profile = await request('GET', '/api/profile/me', { token: res.body.token });
    expect(profile.status).toBe(403);
  });

  it('issues tokens at the current session generation, so revoked ones stay revoked', async () => {
    const { user, authenticator } = await userWithPasskey();
    const before = await signInWithPasskey(authenticator);
    await userStore.upsert(userStore.byId(user.id)!, { revokeSessions: true });
    expect(authService.authenticate(before.body.token)).toEqual({ ok: false, reason: 'revoked' });
    const after = await signInWithPasskey(authenticator);
    expect(authService.authenticate(after.body.token)).toMatchObject({ ok: true });
  });

  it('refuses a registration begun before the account was signed out everywhere', async () => {
    const user = await createUser();
    const begin = await request('POST', '/api/sign-in/passkeys/options', { token: tokenFor(user) });
    await userStore.upsert(userStore.byId(user.id)!, { revokeSessions: true });
    const response = new SoftAuthenticator(ORIGIN).register(begin.body.options);
    const res = await request('POST', '/api/sign-in/passkeys', { token: tokenFor(user), body: { attemptId: begin.body.attemptId, response, name: 'x' } });
    expect(res.status).toBe(400);
  });

  it('keeps passkeys through a password change (an account save from an older copy)', async () => {
    const { user } = await userWithPasskey();
    const stale = { ...user };
    await userStore.upsert(stale, { revokeSessions: true });
    expect(userStore.byId(user.id)!.passkeys).toHaveLength(1);
  });

  it('a removed passkey no longer signs in', async () => {
    const { user, authenticator, passkeyId } = await userWithPasskey();
    const token = tokenFor(user);
    const res = await request('DELETE', `/api/sign-in/passkeys/${encodeURIComponent(passkeyId)}`, { token });
    expect(res.status).toBe(200);
    expect((await request('DELETE', `/api/sign-in/passkeys/${encodeURIComponent(passkeyId)}`, { token })).status).toBe(404);
    expect((await signInWithPasskey(authenticator)).body.error.code).toBe('unknown_passkey');
  });

  it("can't remove someone else's passkey", async () => {
    const { user, passkeyId } = await userWithPasskey();
    const other = await createUser();
    expect((await request('DELETE', `/api/sign-in/passkeys/${encodeURIComponent(passkeyId)}`, { token: tokenFor(other) })).status).toBe(404);
    expect(userStore.byId(user.id)!.passkeys).toHaveLength(1);
  });

  it('refuses to remove the last way to sign in', async () => {
    const { user, passkeyId } = await userWithPasskey();
    // An account with no password (none exist today, but the rule holds).
    await userStore.upsert({ ...userStore.byId(user.id)!, passwordHash: '' });
    const res = await request('DELETE', `/api/sign-in/passkeys/${encodeURIComponent(passkeyId)}`, { token: tokenFor(user) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('last_method');
    expect(userStore.byId(user.id)!.passkeys).toHaveLength(1);
  });
});

// ---- Google ---------------------------------------------------------------------------------

async function startGoogle(token?: string): Promise<{ url: string; browserKey: string }> {
  const res = token
    ? await request('POST', '/api/sign-in/google/link/start', { token })
    : await request('POST', '/api/sign-in/google/start', { body: { remember: false } });
  expect(res.status).toBe(200);
  return res.body;
}

async function callback(query: Record<string, string>): Promise<{ status: number; location: string }> {
  const res = await request('GET', `/api/sign-in/google/callback?${new URLSearchParams(query)}`);
  return { status: res.status, location: res.headers.get('location') ?? '' };
}

const fragment = (location: string) => new URLSearchParams(new URL(location).hash.slice(1));

/** Start, Google approves as `sub`, callback: the ticket and key the app would hold. */
async function throughGoogle(sub: string, token?: string, approve: Parameters<typeof googleApproves>[2] = {}) {
  const start = await startGoogle(token);
  const { state, code } = googleApproves(start.url, sub, approve);
  const back = await callback({ state, code });
  return { start, back, ticket: fragment(back.location).get('google') ?? '', error: fragment(back.location).get('google-error') };
}

async function linkGoogle(user: User, sub: string): Promise<Reply> {
  const token = tokenFor(user);
  const { start, ticket } = await throughGoogle(sub, token);
  return request('POST', '/api/sign-in/google/link/complete', { token, body: { ticket, browserKey: start.browserKey } });
}

describe('Google: link and sign in', () => {
  it('sends the player to Google with PKCE, state and nonce, and the configured redirect URI', async () => {
    const { url } = await startGoogle();
    const params = new URL(url).searchParams;
    expect(url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?')).toBe(true);
    expect(params.get('client_id')).toBe(CLIENT_ID);
    expect(params.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/sign-in/google/callback`);
    expect(params.get('response_type')).toBe('code');
    expect(params.get('scope')).toBe('openid email');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url).not.toContain(CLIENT_SECRET);
  });

  it('links Google from the profile, then signs in with it', async () => {
    const user = await createUser();
    const sub = `g-${randomUUID()}`;
    const token = tokenFor(user);
    const { start, back, ticket } = await throughGoogle(sub, token);
    expect(back.status).toBe(302);
    expect(back.location.startsWith(`${PUBLIC_URL}/profile/me#google=`)).toBe(true);
    const linked = await request('POST', '/api/sign-in/google/link/complete', { token, body: { ticket, browserKey: start.browserKey } });
    expect(linked.status).toBe(200);
    expect(linked.body.google.email).toBe(`${sub}@gmail.example`);
    expect(userStore.byId(user.id)!.google).toMatchObject({ sub });
    // The PKCE verifier went to the token endpoint along with the secret, server to server.
    expect(tokenRequests.at(-1)!.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);

    const signin = await throughGoogle(sub);
    expect(signin.back.location.startsWith(`${PUBLIC_URL}/login#google=`)).toBe(true);
    const res = await request('POST', '/api/sign-in/google/complete', { body: { ticket: signin.ticket, browserKey: signin.start.browserKey } });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ userId: user.id, username: user.username });
    expect(authService.authenticate(res.body.token)).toMatchObject({ ok: true, user: { userId: user.id } });
  });

  it('keys on the Google sub, never the email', async () => {
    const user = await createUser();
    const sub = `g-${randomUUID()}`;
    expect((await linkGoogle(user, sub)).status).toBe(200);
    // Same email, different Google account: no way in.
    const imposter = await throughGoogle(`g-${randomUUID()}`, undefined, { claims: { email: `${sub}@gmail.example` } });
    const res = await request('POST', '/api/sign-in/google/complete', { body: { ticket: imposter.ticket, browserKey: imposter.start.browserKey } });
    expect(res.status).toBe(401);
  });

  it('refuses an unknown Google account with the friendly message, and never creates an account', async () => {
    const accounts = userStore.all().length;
    const { start, ticket } = await throughGoogle(`g-${randomUUID()}`);
    const res = await request('POST', '/api/sign-in/google/complete', { body: { ticket, browserKey: start.browserKey } });
    expect(res.status).toBe(401);
    expect(res.body.error).toEqual({
      code: 'google_not_linked',
      message: 'No account is linked to this Google account. Sign in with your password, then link Google from your profile.',
    });
    expect(userStore.all().length).toBe(accounts);
  });

  it('still requires the password change after a Google sign-in', async () => {
    const user = await createUser();
    const sub = `g-${randomUUID()}`;
    expect((await linkGoogle(user, sub)).status).toBe(200);
    await userStore.upsert({ ...userStore.byId(user.id)!, mustChangePassword: true });
    const { start, ticket } = await throughGoogle(sub);
    const res = await request('POST', '/api/sign-in/google/complete', { body: { ticket, browserKey: start.browserKey } });
    expect(res.status).toBe(200);
    expect(res.body.user.mustChangePassword).toBe(true);
    expect((await request('GET', '/api/sign-in/me', { token: res.body.token })).status).toBe(403);
  });

  it('refuses a Google account already linked to another player', async () => {
    const sub = `g-${randomUUID()}`;
    expect((await linkGoogle(await createUser(), sub)).status).toBe(200);
    const res = await linkGoogle(await createUser(), sub);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('google_taken');
  });

  it('refuses linking a second Google account over the first', async () => {
    const user = await createUser();
    expect((await linkGoogle(user, `g-${randomUUID()}`)).status).toBe(200);
    expect((await linkGoogle(user, `g-${randomUUID()}`)).status).toBe(409);
  });

  it('unlinks, after which Google no longer signs in', async () => {
    const user = await createUser();
    const sub = `g-${randomUUID()}`;
    expect((await linkGoogle(user, sub)).status).toBe(200);
    expect((await request('DELETE', '/api/sign-in/google', { token: tokenFor(user) })).status).toBe(200);
    expect(userStore.byId(user.id)!.google).toBeUndefined();
    expect((await request('DELETE', '/api/sign-in/google', { token: tokenFor(user) })).status).toBe(404);
    const { start, ticket } = await throughGoogle(sub);
    expect((await request('POST', '/api/sign-in/google/complete', { body: { ticket, browserKey: start.browserKey } })).status).toBe(401);
  });

  it('refuses to unlink the last way to sign in', async () => {
    const user = await createUser();
    expect((await linkGoogle(user, `g-${randomUUID()}`)).status).toBe(200);
    await userStore.upsert({ ...userStore.byId(user.id)!, passwordHash: '' });
    const res = await request('DELETE', '/api/sign-in/google', { token: tokenFor(user) });
    expect(res.status).toBe(409);
    expect(userStore.byId(user.id)!.google).toBeDefined();
  });

  it('an admin password reset clears passkeys and the Google link', async () => {
    const { user } = await userWithPasskey();
    expect((await linkGoogle(user, `g-${randomUUID()}`)).status).toBe(200);
    const admin = await userStore.upsert({ ...(await createUser()), role: 'admin' });
    const res = await request('POST', '/api/admin/users/password', {
      token: tokenFor(admin),
      body: { userId: user.id, newPassword: 'a-brand-new-passw0rd' },
    });
    expect(res.status).toBe(200);
    const after = userStore.byId(user.id)!;
    expect(after.passkeys).toBeUndefined();
    expect(after.google).toBeUndefined();
  });
});

describe('Google: refusals', () => {
  it('refuses an unknown state, and a replayed callback', async () => {
    const start = await startGoogle();
    const { state, code } = googleApproves(start.url, 'g-x');
    const forged = await callback({ state: 'not-a-real-state', code });
    expect(forged.status).toBe(302);
    expect(forged.location).toBe(`${PUBLIC_URL}/login#google-error=expired`);
    const first = await callback({ state, code });
    expect(fragment(first.location).get('google')).toBeTruthy();
    const replay = await callback({ state, code });
    expect(replay.location).toBe(`${PUBLIC_URL}/login#google-error=expired`);
  });

  it('refuses a nonce that is not the flow’s', async () => {
    const { error } = await throughGoogle('g-nonce', undefined, { claims: { nonce: 'someone-elses-nonce' } });
    expect(error).toBe('nonce');
  });

  it('refuses a token for another client (aud), or another authorized party (azp)', async () => {
    expect((await throughGoogle('g-aud', undefined, { claims: { aud: 'other-client.apps.googleusercontent.com' } })).error).toBe('invalid_token');
    expect((await throughGoogle('g-azp', undefined, { claims: { azp: 'other-client' } })).error).toBe('invalid_token');
  });

  it('refuses another issuer, an expired token, a token signed by someone else, and an unverified email', async () => {
    expect((await throughGoogle('g-iss', undefined, { claims: { iss: 'https://evil.example' } })).error).toBe('invalid_token');
    const past = Math.floor(Date.now() / 1000) - 7200;
    expect((await throughGoogle('g-exp', undefined, { claims: { iat: past, exp: past + 60 } })).error).toBe('invalid_token');
    expect((await throughGoogle('g-sig', undefined, { signWith: strangerKeys })).error).toBe('invalid_token');
    expect((await throughGoogle('g-email', undefined, { claims: { email_verified: false } })).error).toBe('unverified_email');
  });

  it('refuses a code whose PKCE verifier does not match', async () => {
    const start = await startGoogle();
    const { state, code } = googleApproves(start.url, 'g-pkce');
    pendingCodes.get(code)!.challenge = 'not-the-challenge';
    expect(fragment((await callback({ state, code })).location).get('google-error')).toBe('exchange_failed');
  });

  it('treats a cancel at Google as cancelled, and uses the flow up', async () => {
    const start = await startGoogle();
    const state = new URL(start.url).searchParams.get('state')!;
    expect((await callback({ state, error: 'access_denied' })).location).toBe(`${PUBLIC_URL}/login#google-error=cancelled`);
    expect((await callback({ state, code: 'late' })).location).toBe(`${PUBLIC_URL}/login#google-error=expired`);
  });

  it('refuses a ticket from another browser (wrong browser key), and a ticket used twice', async () => {
    const user = await createUser();
    const sub = `g-${randomUUID()}`;
    expect((await linkGoogle(user, sub)).status).toBe(200);
    const planted = await throughGoogle(sub);
    const wrongKey = await request('POST', '/api/sign-in/google/complete', { body: { ticket: planted.ticket, browserKey: 'x'.repeat(43) } });
    expect(wrongKey.status).toBe(400);
    // The failed attempt used the ticket up, so the right key can't follow it.
    const late = await request('POST', '/api/sign-in/google/complete', { body: { ticket: planted.ticket, browserKey: planted.start.browserKey } });
    expect(late.status).toBe(400);
    const ok = await throughGoogle(sub);
    const body = { ticket: ok.ticket, browserKey: ok.start.browserKey };
    expect((await request('POST', '/api/sign-in/google/complete', { body })).status).toBe(200);
    expect((await request('POST', '/api/sign-in/google/complete', { body })).status).toBe(400);
  });

  it('refuses a link ticket completed by another account, or in another session generation', async () => {
    const alice = await createUser();
    const bob = await createUser();
    const sub = `g-${randomUUID()}`;
    const flow = await throughGoogle(sub, tokenFor(alice));
    const res = await request('POST', '/api/sign-in/google/link/complete', {
      token: tokenFor(bob),
      body: { ticket: flow.ticket, browserKey: flow.start.browserKey },
    });
    expect(res.status).toBe(400);
    expect(userStore.byId(bob.id)!.google).toBeUndefined();
    expect(userStore.byId(alice.id)!.google).toBeUndefined();

    const again = await throughGoogle(sub, tokenFor(alice));
    await userStore.upsert(userStore.byId(alice.id)!, { revokeSessions: true });
    const stale = await request('POST', '/api/sign-in/google/link/complete', {
      token: tokenFor(alice),
      body: { ticket: again.ticket, browserKey: again.start.browserKey },
    });
    expect(stale.status).toBe(400);
  });

  it('keeps sign-in and link tickets apart', async () => {
    const user = await createUser();
    const signinFlow = await throughGoogle(`g-${randomUUID()}`);
    const asLink = await request('POST', '/api/sign-in/google/link/complete', {
      token: tokenFor(user),
      body: { ticket: signinFlow.ticket, browserKey: signinFlow.start.browserKey },
    });
    expect(asLink.status).toBe(400);
    const linkFlow = await throughGoogle(`g-${randomUUID()}`, tokenFor(user));
    const asSignin = await request('POST', '/api/sign-in/google/complete', { body: { ticket: linkFlow.ticket, browserKey: linkFlow.start.browserKey } });
    expect(asSignin.status).toBe(400);
  });

  it('needs a session to start or complete a link', async () => {
    expect((await request('POST', '/api/sign-in/google/link/start')).status).toBe(401);
    expect((await request('POST', '/api/sign-in/google/link/complete', { body: {} })).status).toBe(401);
    const forced = await createUser({ mustChangePassword: true });
    expect((await request('POST', '/api/sign-in/google/link/start', { token: tokenFor(forced) })).status).toBe(403);
  });

  it('rate-limits failed Google sign-ins per IP', async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await request('POST', '/api/sign-in/google/complete', { body: { ticket: 'nope', browserKey: 'nope' } })).status).toBe(400);
    }
    expect((await request('POST', '/api/sign-in/google/complete', { body: { ticket: 'nope', browserKey: 'nope' } })).status).toBe(429);
  });
});
