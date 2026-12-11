import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import type { User } from '../types';

/**
 * End-to-end auth checks against the real HTTP + Socket.IO server and the
 * real file-backed user store (in a temp dir).
 */

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;
type Hasher = typeof import('./passwordHasher').passwordHasher;

let dir: string;
let app: App;
let userStore: Store;
let passwordHasher: Hasher;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;
const sockets: ClientSocket[] = [];

const ALLOWED = 'https://allowed.example';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-auth-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  ({ passwordHasher } = await import('./passwordHasher'));
  server = await app.startServer(0, { allowedOrigins: [ALLOWED] });
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.disconnect();
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
/** Creates a user with a cheap hash; unique username per call so limiter state never leaks between tests. */
async function createUser(prefix: string, password: string, role: User['role'] = 'player', mustChangePassword = false): Promise<User> {
  seq += 1;
  const username = `${prefix}${seq}`;
  const user: User = {
    id: `id-${username}`,
    username,
    passwordHash: bcrypt.hashSync(password, 4),
    displayName: username.toUpperCase(),
    role,
    tokenVersion: 0,
    mustChangePassword,
    games: [],
  };
  await userStore.upsert(user);
  return user;
}

interface Reply {
  status: number;
  headers: Headers;
  body: any;
}

async function request(method: string, url: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

async function login(username: string, password: string, ip?: string): Promise<Reply> {
  return request('POST', '/api/auth/login', { body: { username, password }, headers: ip ? { 'X-Forwarded-For': ip } : {} });
}

async function tokenOf(username: string, password: string): Promise<string> {
  const reply = await login(username, password);
  expect(reply.status).toBe(200);
  return reply.body.token;
}

interface Probe {
  socket: ClientSocket;
  events: string[];
}

/** Opens a socket and resolves once it connects, or with the connect_error message. */
function openSocket(token: string, { deviceId, origin }: { deviceId?: string; origin?: string } = {}): Promise<Probe & { error?: string }> {
  const socket = connectClient(base, {
    path: app.SOCKET_IO_PATH,
    auth: { token, deviceId },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: origin ? { Origin: origin } : undefined,
  });
  sockets.push(socket);
  const events: string[] = [];
  for (const event of ['session:ready', 'session:conflict', 'session:revoked', 'disconnect']) {
    socket.on(event, () => events.push(event));
  }
  return new Promise((resolve) => {
    socket.on('connect', () => resolve({ socket, events }));
    socket.on('connect_error', (err) => resolve({ socket, events, error: err.message }));
  });
}

async function waitUntil(check: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('token revocation', () => {
  it('a password change revokes the old token on REST and socket, keeps the caller signed in', async () => {
    const alice = await createUser('alice', 'old-password-1');
    const oldToken = await tokenOf(alice.username, 'old-password-1');

    const caller = await openSocket(oldToken, { deviceId: 'device-a' });
    const other = await openSocket(oldToken, { deviceId: 'device-b' });
    expect(caller.error).toBeUndefined();
    expect(other.error).toBeUndefined();
    expect((await request('GET', `/api/players/${alice.username}`, { token: oldToken })).status).toBe(200);

    const changed = await request('POST', '/api/auth/change-password', {
      token: oldToken,
      body: { currentPassword: 'old-password-1', newPassword: 'new-password-1', socketId: caller.socket.id },
    });
    expect(changed.status).toBe(200);
    expect(typeof changed.body.token).toBe('string');
    const newToken: string = changed.body.token;

    // The other socket is told and dropped; the caller's own socket stays.
    await waitUntil(() => other.events.includes('disconnect'), 'other socket dropped');
    expect(other.events).toContain('session:revoked');
    expect(caller.socket.connected).toBe(true);
    expect(caller.events).not.toContain('session:revoked');

    // REST: the old token is refused with a machine-readable code; the new one works.
    const stale = await request('GET', `/api/players/${alice.username}`, { token: oldToken });
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('session_revoked');
    expect((await request('GET', `/api/players/${alice.username}`, { token: newToken })).status).toBe(200);

    // Socket: a new handshake with the old token is refused; the new token connects.
    const retry = await openSocket(oldToken);
    expect(retry.error).toMatch(/revoked/i);
    const fresh = await openSocket(newToken);
    expect(fresh.error).toBeUndefined();

    // And the new password is the one that logs in.
    expect((await login(alice.username, 'old-password-1')).status).toBe(401);
    expect((await login(alice.username, 'new-password-1')).status).toBe(200);
  });

  it('without a socketId, a password change drops every socket of the account', async () => {
    const user = await createUser('dora', 'old-password-1');
    const token = await tokenOf(user.username, 'old-password-1');
    const probe = await openSocket(token);
    const changed = await request('POST', '/api/auth/change-password', {
      token,
      body: { currentPassword: 'old-password-1', newPassword: 'new-password-1' },
    });
    expect(changed.status).toBe(200);
    await waitUntil(() => probe.events.includes('disconnect'), 'socket dropped');
  });

  it('an admin password reset signs the player out everywhere', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const bob = await createUser('bob', 'bob-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const bobToken = await tokenOf(bob.username, 'bob-password-1');
    const bobSocket = await openSocket(bobToken);

    const reset = await request('POST', '/api/admin/users/password', {
      token: adminToken,
      body: { userId: bob.id, newPassword: 'reset-password-1' },
    });
    expect(reset.status).toBe(200);
    await waitUntil(() => bobSocket.events.includes('session:revoked'), 'bob socket revoked');
    expect((await request('GET', `/api/players/${bob.username}`, { token: bobToken })).status).toBe(401);
    // The admin's own session is untouched.
    expect((await request('GET', '/api/admin/users', { token: adminToken })).status).toBe(200);
  });

  it('deleting an account invalidates its tokens and drops its sockets', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const carl = await createUser('carl', 'carl-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const carlToken = await tokenOf(carl.username, 'carl-password-1');
    const carlSocket = await openSocket(carlToken);

    expect((await request('POST', '/api/admin/users/delete', { token: adminToken, body: { userId: carl.id } })).status).toBe(200);
    await waitUntil(() => carlSocket.events.includes('disconnect'), 'carl socket dropped');
    const after = await request('GET', `/api/players/${admin.username}`, { token: carlToken });
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe('session_revoked');
  });

  it('a role change in the store takes effect without a new token', async () => {
    const eve = await createUser('eve', 'eve-password-1');
    const token = await tokenOf(eve.username, 'eve-password-1');
    expect((await request('GET', '/api/admin/users', { token })).status).toBe(403);
    await userStore.upsert({ ...userStore.byUsername(eve.username)!, role: 'admin' });
    expect((await request('GET', '/api/admin/users', { token })).status).toBe(200);
  });
});

describe('forced password change', () => {
  const REQUIRED = { error: { message: 'Password change required.', code: 'password_change_required' } };

  it('login says so, and every other route refuses the token with a 403', async () => {
    const admin = await createUser('fresh', 'given-password-1', 'super_admin', true);
    const reply = await login(admin.username, 'given-password-1');
    expect(reply.status).toBe(200);
    expect(reply.body.user).toMatchObject({ username: admin.username, mustChangePassword: true });
    const token: string = reply.body.token;

    const profile = await request('GET', `/api/players/${admin.username}`, { token });
    expect(profile.status).toBe(403);
    expect(profile.body).toEqual(REQUIRED);
    // Admin routes say "change your password" too, not "only an admin".
    const users = await request('GET', '/api/admin/users', { token });
    expect(users.status).toBe(403);
    expect(users.body).toEqual(REQUIRED);
    const create = await request('POST', '/api/admin/users', {
      token,
      body: { username: `blocked${seq}`, password: 'long-enough-1', displayName: 'Blocked' },
    });
    expect(create.status).toBe(403);
    expect(create.body).toEqual(REQUIRED);
    const reset = await request('POST', '/api/admin/users/password', { token, body: { userId: 'anyone', newPassword: 'long-enough-1' } });
    expect(reset.status).toBe(403);
    const remove = await request('POST', '/api/admin/users/delete', { token, body: { userId: 'anyone' } });
    expect(remove.status).toBe(403);
  });

  it('refuses the socket handshake with the same error and a code', async () => {
    const user = await createUser('sockfresh', 'given-password-1', 'player', true);
    const token = await tokenOf(user.username, 'given-password-1');
    const socket = connectClient(base, {
      path: app.SOCKET_IO_PATH,
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    const err = await new Promise<Error & { data?: { code?: string } }>((resolve, reject) => {
      socket.on('connect', () => reject(new Error('socket connected')));
      socket.on('connect_error', resolve);
    });
    expect(err.message).toBe('Password change required.');
    expect(err.data?.code).toBe('password_change_required');
  });

  it('still allows login, health and change-password; the change clears the flag and opens everything', async () => {
    const user = await createUser('opens', 'given-password-1', 'player', true);
    const token = await tokenOf(user.username, 'given-password-1');
    expect((await request('GET', '/api/health', { token })).status).toBe(200);

    // The route is open: a wrong current password is a 401, a reused one a 400.
    const wrong = await request('POST', '/api/auth/change-password', {
      token,
      body: { currentPassword: 'not-the-password', newPassword: 'my-own-password-1' },
    });
    expect(wrong.status).toBe(401);
    const reused = await request('POST', '/api/auth/change-password', {
      token,
      body: { currentPassword: 'given-password-1', newPassword: 'given-password-1' },
    });
    expect(reused.status).toBe(400);
    expect(reused.body.error.message).toMatch(/different/);
    expect(userStore.byUsername(user.username)!.mustChangePassword).toBe(true);

    const changed = await request('POST', '/api/auth/change-password', {
      token,
      body: { currentPassword: 'given-password-1', newPassword: 'my-own-password-1' },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.user).toMatchObject({ userId: user.id, mustChangePassword: false });
    expect(userStore.byUsername(user.username)!.mustChangePassword).toBe(false);
    const fresh: string = changed.body.token;

    expect((await request('GET', `/api/players/${user.username}`, { token: fresh })).status).toBe(200);
    const socket = await openSocket(fresh);
    expect(socket.error).toBeUndefined();
    // The flagged token was revoked by the change: 401 session_revoked, not the 403.
    const stale = await request('GET', `/api/players/${user.username}`, { token });
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('session_revoked');
    expect((await login(user.username, 'my-own-password-1')).body.user.mustChangePassword).toBe(false);
  });

  it('a revoked token is refused as revoked even while the flag is set', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const pat = await createUser('patty', 'pat-password-1', 'player', true);
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const patToken = await tokenOf(pat.username, 'pat-password-1');
    expect((await request('POST', '/api/admin/users/password', { token: adminToken, body: { userId: pat.id, newPassword: 'reset-password-1' } })).status).toBe(200);
    const stale = await request('POST', '/api/auth/change-password', {
      token: patToken,
      body: { currentPassword: 'reset-password-1', newPassword: 'my-own-password-1' },
    });
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('session_revoked');
  });

  it('an admin reset makes the player change it at next sign-in; the admin is not affected', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const bob = await createUser('bobby', 'bob-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const reset = await request('POST', '/api/admin/users/password', {
      token: adminToken,
      body: { userId: bob.id, newPassword: 'reset-password-1' },
    });
    expect(reset.status).toBe(200);
    expect(userStore.byUsername(bob.username)!.mustChangePassword).toBe(true);
    expect(userStore.byUsername(admin.username)!.mustChangePassword).toBe(false);

    const bobLogin = await login(bob.username, 'reset-password-1');
    expect(bobLogin.body.user.mustChangePassword).toBe(true);
    expect((await request('GET', `/api/players/${bob.username}`, { token: bobLogin.body.token })).status).toBe(403);
    expect((await request('GET', '/api/admin/users', { token: adminToken })).status).toBe(200);
  });

  it('an account created by an admin must change its password too', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    seq += 1;
    const username = `made${seq}`;
    const created = await request('POST', '/api/admin/users', {
      token: adminToken,
      body: { username, password: 'given-password-1', displayName: 'Made' },
    });
    expect(created.status).toBe(200);
    expect(userStore.byUsername(username)!.mustChangePassword).toBe(true);
    expect((await login(username, 'given-password-1')).body.user.mustChangePassword).toBe(true);
  });
});

/** Holds the next passwordHasher.hash call (a route hashing a new password) until released; later calls run as usual. Compares are never held. */
function holdNextHash() {
  const realHash = passwordHasher.hash.bind(passwordHasher);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let holding = false;
  vi.spyOn(passwordHasher, 'hash').mockImplementation((password, rounds) => {
    if (holding) return realHash(password, rounds);
    holding = true;
    return gate.then(() => realHash(password, rounds));
  });
  return { holding: () => holding, release };
}

describe('account changes racing each other', () => {
  // Each route reads the account, awaits bcrypt, then saves. These land
  // another change while the first one is hashing.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a password change hashing while an admin deletes the account gets a 404, and the account stays deleted', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const dan = await createUser('dan', 'dan-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const danToken = await tokenOf(dan.username, 'dan-password-1');

    const hash = holdNextHash();
    const change = request('POST', '/api/auth/change-password', {
      token: danToken,
      body: { currentPassword: 'dan-password-1', newPassword: 'dan-new-password-1' },
    });
    await waitUntil(hash.holding, 'change hashing');
    expect((await request('POST', '/api/admin/users/delete', { token: adminToken, body: { userId: dan.id } })).status).toBe(200);
    hash.release();

    expect((await change).status).toBe(404);
    expect(userStore.byId(dan.id)).toBeUndefined();
    expect(fs.existsSync(path.join(dir, `${dan.username}.json`))).toBe(false);
    expect((await login(dan.username, 'dan-new-password-1')).status).toBe(401);
  });

  it('an admin reset hashing while another admin deletes the account gets a 404, and the account stays deleted', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const fay = await createUser('fay', 'fay-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');

    const hash = holdNextHash();
    const reset = request('POST', '/api/admin/users/password', { token: adminToken, body: { userId: fay.id, newPassword: 'reset-password-1' } });
    await waitUntil(hash.holding, 'reset hashing');
    expect((await request('POST', '/api/admin/users/delete', { token: adminToken, body: { userId: fay.id } })).status).toBe(200);
    hash.release();

    const reply = await reset;
    expect(reply.status).toBe(404);
    expect(reply.body.error.message).toBe('That account no longer exists.');
    expect(userStore.byId(fay.id)).toBeUndefined();
    expect(fs.existsSync(path.join(dir, `${fay.username}.json`))).toBe(false);
  });

  it("a player's own password change during an admin reset is signed out by the reset", async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const eve = await createUser('eve', 'eve-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const eveToken = await tokenOf(eve.username, 'eve-password-1');

    const hash = holdNextHash();
    const reset = request('POST', '/api/admin/users/password', { token: adminToken, body: { userId: eve.id, newPassword: 'reset-password-1' } });
    await waitUntil(hash.holding, 'reset hashing');
    const change = await request('POST', '/api/auth/change-password', {
      token: eveToken,
      body: { currentPassword: 'eve-password-1', newPassword: 'eve-new-password-1' },
    });
    expect(change.status).toBe(200);
    hash.release();
    expect((await reset).status).toBe(200);

    // The reset landed last: the token from her own change no longer works, and only the reset password does.
    const stale = await request('GET', `/api/players/${eve.username}`, { token: change.body.token });
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('session_revoked');
    expect((await login(eve.username, 'eve-new-password-1')).status).toBe(401);
    expect((await login(eve.username, 'reset-password-1')).body.user.mustChangePassword).toBe(true);
  });

  it("an admin reset during a player's own password change wins: the change is refused as signed out", async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const gus = await createUser('gus', 'gus-password-1');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    const gusToken = await tokenOf(gus.username, 'gus-password-1');

    const hash = holdNextHash();
    const change = request('POST', '/api/auth/change-password', {
      token: gusToken,
      body: { currentPassword: 'gus-password-1', newPassword: 'gus-new-password-1' },
    });
    await waitUntil(hash.holding, 'change hashing');
    expect((await request('POST', '/api/admin/users/password', { token: adminToken, body: { userId: gus.id, newPassword: 'reset-password-1' } })).status).toBe(200);
    hash.release();

    const reply = await change;
    expect(reply.status).toBe(401);
    expect(reply.body.error.code).toBe('session_revoked');
    expect((await login(gus.username, 'gus-new-password-1')).status).toBe(401);
    expect((await login(gus.username, 'reset-password-1')).body.user.mustChangePassword).toBe(true);
  });

  it('two admins creating the same username at once: one gets it, the other a 409', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const adminToken = await tokenOf(admin.username, 'admin-password-1');
    seq += 1;
    const username = `twin${seq}`;

    const hash = holdNextHash();
    const first = request('POST', '/api/admin/users', { token: adminToken, body: { username, password: 'first-password-1', displayName: 'First' } });
    await waitUntil(hash.holding, 'first create hashing');
    const second = await request('POST', '/api/admin/users', { token: adminToken, body: { username, password: 'second-password-1', displayName: 'Second' } });
    expect(second.status).toBe(200);
    hash.release();

    const reply = await first;
    expect(reply.status).toBe(409);
    expect(reply.body.error.message).toBe('That username is already taken.');
    expect(userStore.byUsername(username)!.id).toBe(second.body.user.id);
    expect((await login(username, 'second-password-1')).status).toBe(200);
    expect((await login(username, 'first-password-1')).status).toBe(401);
  });
});

describe('password worker pool', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers 503 with a retry hint when the hashing queue is full', async () => {
    const { PasswordHasherBusyError } = await import('./passwordHasher');
    const user = await createUser('busy', 'busy-password-1');
    vi.spyOn(passwordHasher, 'compare').mockRejectedValueOnce(new PasswordHasherBusyError());
    const reply = await login(user.username, 'busy-password-1');
    expect(reply.status).toBe(503);
    expect(reply.headers.get('retry-after')).toBe('2');
    expect(reply.body.error.message).toBe('The server is busy. Try again in a moment.');
    // The next try goes through.
    expect((await login(user.username, 'busy-password-1')).status).toBe(200);
  });

  it('caps password checks in flight per IP: a flood of different usernames from one client gets 429s, others still sign in', async () => {
    const { MAX_PASSWORD_JOBS_PER_IP, passwordJobLimiter } = await import('./passwordJobLimiter');
    const realCompare = passwordHasher.compare.bind(passwordHasher);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    vi.spyOn(passwordHasher, 'compare').mockImplementation(async (password, hash) => {
      held += 1;
      await gate;
      return realCompare(password, hash);
    });
    const flooder = '203.0.113.7';
    const flood = Array.from({ length: MAX_PASSWORD_JOBS_PER_IP }, (_, i) => login(`flood${seq}x${i}`, 'whatever-password-1', flooder));
    await waitUntil(() => held === MAX_PASSWORD_JOBS_PER_IP, 'flood holding every slot');
    expect(passwordJobLimiter.count(flooder)).toBe(MAX_PASSWORD_JOBS_PER_IP);

    const refused = await login('flood-one-more', 'whatever-password-1', flooder);
    expect(refused.status).toBe(429);
    expect(refused.body.error.message).toBe('Too many requests. Slow down.');
    expect(held).toBe(MAX_PASSWORD_JOBS_PER_IP); // Refused before any bcrypt work.

    // Someone else, from another IP, is not held back by the flood's cap.
    const user = await createUser('calm', 'calm-password-1');
    const other = login(user.username, 'calm-password-1', '198.51.100.9');
    await waitUntil(() => held === MAX_PASSWORD_JOBS_PER_IP + 1, 'other IP checking');
    release();
    expect((await other).status).toBe(200);
    for (const reply of await Promise.all(flood)) expect(reply.status).toBe(401);

    // Every slot is given back, failures included.
    expect(passwordJobLimiter.count(flooder)).toBe(0);
    expect((await login(user.username, 'calm-password-1', flooder)).status).toBe(200);
  });

  it("one server closing doesn't stop another server's password checks in the same process", async () => {
    const second = await app.startServer(0, { allowedOrigins: [ALLOWED] });
    const user = await createUser('pair', 'pair-password-1');
    // A cost-10 hash takes tens of ms in a worker: still running when `second` closes.
    const hashing = passwordHasher.hash('pair-new-password-1');
    const signingIn = login(user.username, 'pair-password-1');
    await second.close();
    await expect(hashing).resolves.toMatch(/^\$2[ab]\$10\$/);
    expect((await signingIn).status).toBe(200);
    expect((await login(user.username, 'pair-password-1')).status).toBe(200);
  });
});

describe('players endpoint', () => {
  it('does not expose role', async () => {
    const user = await createUser('pat', 'pat-password-1', 'admin');
    const token = await tokenOf(user.username, 'pat-password-1');
    const reply = await request('GET', `/api/players/${user.username}`, { token });
    expect(reply.status).toBe(200);
    expect(reply.body.role).toBeUndefined();
    expect(reply.body.username).toBe(user.username);
  });
});

describe('login rate limits', () => {
  it('caps failures per username across IPs (20 an hour) with the same 429 shape', async () => {
    const user = await createUser('target', 'right-password-1');
    for (let i = 0; i < 20; i++) {
      const reply = await login(user.username, 'wrong', `10.0.0.${i + 1}`);
      expect(reply.status).toBe(401);
    }
    const blocked = await login(user.username, 'right-password-1', '10.0.1.1');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: { message: expect.stringMatching(/Too many attempts, try again in \d+ minutes?\./) } });
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(15 * 60);
    // Another username from the same IP is unaffected.
    const other = await createUser('bystander', 'right-password-1');
    expect((await login(other.username, 'right-password-1', '10.0.1.1')).status).toBe(200);
  });

  it('limits currentPassword guesses on change-password', async () => {
    const user = await createUser('guessme', 'right-password-1');
    const token = await tokenOf(user.username, 'right-password-1');
    for (let i = 0; i < 10; i++) {
      const reply = await request('POST', '/api/auth/change-password', {
        token,
        body: { currentPassword: `wrong-${i}`, newPassword: 'new-password-1' },
      });
      expect(reply.status).toBe(401);
    }
    const blocked = await request('POST', '/api/auth/change-password', {
      token,
      body: { currentPassword: 'right-password-1', newPassword: 'new-password-1' },
    });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/Too many attempts/);
  });
});

describe('password rules', () => {
  it('change-password needs 10+ characters and at most 72 bytes', async () => {
    const user = await createUser('rules', 'right-password-1');
    const token = await tokenOf(user.username, 'right-password-1');
    const attempt = (newPassword: string) =>
      request('POST', '/api/auth/change-password', { token, body: { currentPassword: 'right-password-1', newPassword } });

    const short = await attempt('nine-char');
    expect(short.status).toBe(400);
    expect(short.body.error.message).toMatch(/at least 10/);
    expect((await attempt('a'.repeat(73))).status).toBe(400);
    // 37 characters but 74 bytes in UTF-8.
    const wide = await attempt('é'.repeat(37));
    expect(wide.status).toBe(400);
    expect(wide.body.error.message).toMatch(/72 bytes/);
    expect((await attempt('a'.repeat(72))).status).toBe(200);
  });

  it('admin create and reset enforce the same rules', async () => {
    const admin = await createUser('boss', 'admin-password-1', 'admin');
    const token = await tokenOf(admin.username, 'admin-password-1');
    seq += 1;
    const create = (password: string) =>
      request('POST', '/api/admin/users', { token, body: { username: `newbie${seq}`, password, displayName: 'Newbie' } });
    expect((await create('short')).status).toBe(400);
    expect((await create('x'.repeat(73))).status).toBe(400);
    const created = await create('long-enough-1');
    expect(created.status).toBe(200);

    const reset = (newPassword: string) =>
      request('POST', '/api/admin/users/password', { token, body: { userId: created.body.user.id, newPassword } });
    expect((await reset('short')).status).toBe(400);
    expect((await reset('long-enough-2')).status).toBe(200);
  });

  it('an existing short password still logs in', async () => {
    const user = await createUser('legacy', 'abc123');
    expect((await login(user.username, 'abc123')).status).toBe(200);
  });
});

describe('CORS / allowed origins', () => {
  it('reflects only allowed or same-host origins on the REST API', async () => {
    const evil = await request('GET', '/api/health', { headers: { Origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();

    const allowed = await request('GET', '/api/health', { headers: { Origin: ALLOWED } });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(ALLOWED);

    // Same hostname as the Host header (port and scheme ignored: nginx drops the port).
    const sameHost = await request('GET', '/api/health', { headers: { Origin: 'https://127.0.0.1:8443' } });
    expect(sameHost.headers.get('access-control-allow-origin')).toBe('https://127.0.0.1:8443');

    // No Origin at all (curl, health checks): served normally.
    const none = await request('GET', '/api/health');
    expect(none.status).toBe(200);
  });

  it('refuses a socket handshake from a foreign origin', async () => {
    const user = await createUser('sock', 'sock-password-1');
    const token = await tokenOf(user.username, 'sock-password-1');
    const evil = await openSocket(token, { origin: 'https://evil.example' });
    expect(evil.error).toBeDefined();
    const allowed = await openSocket(token, { origin: ALLOWED });
    expect(allowed.error).toBeUndefined();
    const noOrigin = await openSocket(token);
    expect(noOrigin.error).toBeUndefined();
  });
});
