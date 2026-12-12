import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

/**
 * Guest pass minting (`POST /api/guest/join`) and the REST routes' refusal of
 * guest passes, against the real HTTP server and a temp-dir user store.
 */

type App = typeof import('../app');
type Engine = typeof import('../game/game.engine').gameEngine;
type Store = typeof import('../db/userStore').userStore;
type Tokens = typeof import('./guest.token').guestTokens;

let dir: string;
let app: App;
let engine: Engine;
let userStore: Store;
let guestTokens: Tokens;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-guest-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  app = await import('../app');
  ({ gameEngine: engine } = await import('../game/game.engine'));
  ({ userStore } = await import('../db/userStore'));
  ({ guestTokens } = await import('./guest.token'));
  server = await app.startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  const { partyStore } = await import('../party/party.store');
  for (const party of partyStore.all()) engine.closeParty(party);
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
/** A distinct client IP per call, so the per-IP mint limit never leaks between tests. */
function nextIp(): string {
  seq += 1;
  return `203.0.113.${seq}`;
}

async function createUser(prefix: string, role: User['role'] = 'player'): Promise<User> {
  seq += 1;
  const username = `${prefix}${seq}`;
  const user: User = {
    id: `id-${username}`,
    username,
    passwordHash: bcrypt.hashSync('secret1', 4),
    displayName: username.toUpperCase(),
    role,
    tokenVersion: 0,
    mustChangePassword: false,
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

async function request(method: string, url: string, { token, body, ip }: { token?: string; body?: unknown; ip?: string } = {}): Promise<Reply> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ip ? { 'X-Forwarded-For': ip } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const mint = (roomCode: unknown, displayName: unknown, ip: string = nextIp()) => request('POST', '/api/guest/join', { body: { roomCode, displayName }, ip });

function room(maxPlayers?: number) {
  seq += 1;
  return engine.createParty(`host-${seq}`, `Host${seq}`, 'player', maxPlayers);
}

describe('POST /api/guest/join', () => {
  it('mints a pass bound to the room, with a guest user and a 4-hour expiry', async () => {
    const party = room();
    const reply = await mint(party.roomCode.toLowerCase(), '  Mary   Ann ');
    expect(reply.status).toBe(200);
    expect(reply.body.user).toEqual({
      userId: expect.stringMatching(/^guest-/),
      username: '',
      displayName: 'Mary Ann',
      role: 'player',
      mustChangePassword: false,
      guest: true,
      roomCode: party.roomCode,
    });
    const pass = guestTokens.verify(reply.body.token)!;
    expect(pass).toEqual({ guestId: reply.body.user.userId, displayName: 'Mary Ann', roomCode: party.roomCode, roomCreatedAt: party.createdAt });
    const hours = (reply.body.expiresAt - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(3.9);
    expect(hours).toBeLessThanOrEqual(4);
    // Minting takes no seat: the guest joins over the socket.
    expect(party.players.size).toBe(1);
  });

  it('refuses a room that does not exist', async () => {
    expect((await mint('ZZZZ', 'Visitor')).status).toBe(404);
    expect((await mint(undefined, 'Visitor')).status).toBe(404);
    expect((await mint({ $ne: null }, 'Visitor')).status).toBe(404);
  });

  it('refuses a room its host closed, saying so, and a pass minted before stops working', async () => {
    const party = room();
    const before = await mint(party.roomCode, 'Early');
    expect(before.status).toBe(200);
    engine.closeByHost(party.roomCode, party.adminUserId);
    const reply = await mint(party.roomCode, 'Visitor');
    expect(reply.status).toBe(404);
    expect(reply.body.error.message).toBe('This party was closed.');
    // The earlier pass names a room that no longer exists.
    const { partyStore } = await import('../party/party.store');
    const pass = guestTokens.verify(before.body.token)!;
    expect(partyStore.get(pass.roomCode)).toBeUndefined();
  });

  it('refuses a room whose game has started', async () => {
    const party = room();
    engine.joinParty(party.roomCode, 'bob-started', 'BOB', 'player');
    for (const id of party.players.keys()) {
      engine.randomizeLayout(party.roomCode, id);
      engine.setReady(party.roomCode, id);
    }
    engine.startGame(party.roomCode, party.adminUserId);
    const reply = await mint(party.roomCode, 'Visitor');
    expect(reply.status).toBe(404);
    expect(reply.body.error.message).toBe('Room not found or not joinable.');
  });

  it('refuses a full room', async () => {
    const party = room(2);
    engine.joinParty(party.roomCode, 'bob-full', 'BOB', 'player');
    expect((await mint(party.roomCode, 'Visitor')).status).toBe(404);
  });

  it('refuses a name someone in the room already uses', async () => {
    const party = room();
    const reply = await mint(party.roomCode, party.players.get(party.adminUserId)!.displayName.toLowerCase());
    expect(reply.status).toBe(409);
  });

  it('refuses a bot-style name', async () => {
    const party = room();
    const reply = await mint(party.roomCode, 'bot 2');
    expect(reply.status).toBe(400);
    expect(reply.body.error.message).toMatch(/kept for practice bots/);
  });

  it('refuses a browser whose guest the host kicked from this room, under any name', async () => {
    const party = room();
    const first = await request('POST', '/api/guest/join', { body: { roomCode: party.roomCode, displayName: 'Visitor', deviceId: 'browser-1' }, ip: nextIp() });
    expect(first.status).toBe(200);
    const { deviceKey } = await import('./guest.identity');
    engine.joinParty(party.roomCode, first.body.user.userId, 'Visitor', 'player', { guest: true, deviceKey: deviceKey('browser-1') });
    engine.kickPlayer(party.roomCode, party.adminUserId, first.body.user.userId);

    const again = await request('POST', '/api/guest/join', { body: { roomCode: party.roomCode, displayName: 'New Name', deviceId: 'browser-1' }, ip: nextIp() });
    expect(again.status).toBe(403);
    expect(again.body.error.message).toMatch(/removed you from this room/);
    // Another browser, or a room the guest was never kicked from, is fine.
    const other = await request('POST', '/api/guest/join', { body: { roomCode: party.roomCode, displayName: 'New Name', deviceId: 'browser-2' }, ip: nextIp() });
    expect(other.status).toBe(200);
    const elsewhere = await request('POST', '/api/guest/join', { body: { roomCode: room().roomCode, displayName: 'Visitor', deviceId: 'browser-1' }, ip: nextIp() });
    expect(elsewhere.status).toBe(200);
  });

  it.each([['a'], ['x'.repeat(21)], ['<img src=x>'], ['Аlice'], [42], [undefined]])('refuses a bad name: %s', async (name) => {
    const party = room();
    const reply = await mint(party.roomCode, name);
    expect(reply.status).toBe(400);
    expect(reply.body.error.message).toMatch(/^Name must be 2-20 characters/);
  });

  it('rate-limits failed room codes per client IP: 10 per 15 minutes, then 429 for every try', async () => {
    const party = room();
    const ip = nextIp();
    for (let i = 0; i < 10; i++) {
      expect((await mint('ZZZZ', 'Visitor', ip)).status).toBe(404);
    }
    // Even a good code is refused now, and so is a bad name: nothing is looked up.
    const limited = await mint(party.roomCode, 'Visitor', ip);
    expect(limited.status).toBe(429);
    expect(limited.body.error.message).toBe('Too many tries. Wait a few minutes.');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await mint(party.roomCode, 'x', ip)).status).toBe(429);
    // Someone else is not affected.
    expect((await mint(party.roomCode, 'Visitor')).status).toBe(200);
  });

  it('counts unknown, started, full and malformed codes alike', async () => {
    const ip = nextIp();
    const started = room();
    engine.joinParty(started.roomCode, 'bob-count', 'BOB', 'player');
    for (const id of started.players.keys()) {
      engine.randomizeLayout(started.roomCode, id);
      engine.setReady(started.roomCode, id);
    }
    engine.startGame(started.roomCode, started.adminUserId);
    const full = room(2);
    engine.joinParty(full.roomCode, 'bob-count-full', 'BOB', 'player');
    const codes: unknown[] = ['ZZZZ', started.roomCode, full.roomCode, 'O0I1', 'TOOLONG', '', 42, null, undefined, { $ne: null }];
    for (const code of codes) {
      const reply = await mint(code, 'Visitor', ip);
      expect(reply.status).toBe(404);
      expect(reply.body.error.message).toBe('Room not found or not joinable.');
    }
    expect((await mint(room().roomCode, 'Visitor', ip)).status).toBe(429);
  });

  it('never counts a successful join, so a whole party behind one address gets in', async () => {
    const ip = nextIp();
    for (let i = 0; i < 30; i++) {
      expect((await mint(room().roomCode, 'Visitor', ip)).status).toBe(200);
    }
    for (let i = 0; i < 9; i++) {
      expect((await mint('ZZZZ', 'Visitor', ip)).status).toBe(404);
    }
    expect((await mint(room().roomCode, 'Visitor', ip)).status).toBe(200);
    expect((await mint('ZZZZ', 'Visitor', ip)).status).toBe(404);
    expect((await mint(room().roomCode, 'Visitor', ip)).status).toBe(429);
  });

  it('does not count name problems on a good code (bad, bot-style or taken names)', async () => {
    const party = room();
    const ip = nextIp();
    const hostName = party.players.get(party.adminUserId)!.displayName;
    for (let i = 0; i < 5; i++) {
      expect((await mint(party.roomCode, 'x', ip)).status).toBe(400);
      expect((await mint(party.roomCode, 'Bot 3', ip)).status).toBe(400);
      expect((await mint(party.roomCode, hostName, ip)).status).toBe(409);
    }
    expect((await mint(party.roomCode, 'Visitor', ip)).status).toBe(200);
  });

  it('rate-limits per device id too, across addresses', async () => {
    const party = room();
    const withDevice = (roomCode: string, deviceId: string, ip = nextIp()) =>
      request('POST', '/api/guest/join', { body: { roomCode, displayName: 'Visitor', deviceId }, ip });
    for (let i = 0; i < 10; i++) {
      expect((await withDevice('ZZZZ', 'hopping-browser')).status).toBe(404);
    }
    const limited = await withDevice(party.roomCode, 'hopping-browser');
    expect(limited.status).toBe(429);
    expect(limited.body.error.message).toBe('Too many tries. Wait a few minutes.');
    // Another browser on a fresh address is fine.
    expect((await withDevice(party.roomCode, 'other-browser')).status).toBe(200);
  });

  it('keys the limit on the address the proxy saw, not a client-supplied X-Forwarded-For prefix', async () => {
    const party = room();
    const proxySaw = nextIp();
    for (let i = 0; i < 10; i++) {
      expect((await mint('ZZZZ', 'Visitor', `198.51.100.${i}, ${proxySaw}`)).status).toBe(404);
    }
    expect((await mint(party.roomCode, 'Visitor', `198.51.100.250, ${proxySaw}`)).status).toBe(429);
  });

});

describe('a guest pass on the REST routes', () => {
  it('is refused with 403 guest_forbidden by account, admin and player routes', async () => {
    const party = room();
    const other = await createUser('target');
    const { body } = await mint(party.roomCode, 'Visitor');
    const token = body.token as string;
    const tries: Array<[string, string, unknown?]> = [
      ['POST', '/api/auth/change-password', { currentPassword: 'x', newPassword: 'whatever123' }],
      ['GET', '/api/admin/users'],
      ['POST', '/api/admin/users', { username: 'sneaky', displayName: 'Sneaky', password: 'whatever123' }],
      ['POST', '/api/admin/users/password', { userId: other.id, password: 'whatever123' }],
      ['POST', '/api/admin/users/delete', { userId: other.id }],
      ['GET', `/api/players/${other.username}`],
    ];
    for (const [method, url, payload] of tries) {
      const reply = await request(method, url, { token, body: payload });
      expect({ url, status: reply.status, code: reply.body?.error?.code }).toEqual({ url, status: 403, code: 'guest_forbidden' });
    }
    expect(userStore.byUsername('sneaky')).toBeUndefined();
    expect(userStore.byUsername(other.username)).toBeDefined();
  });

  it('login does not take a guest pass as a password or identity', async () => {
    const party = room();
    const { body } = await mint(party.roomCode, 'Visitor');
    const reply = await request('POST', '/api/auth/login', { body: { username: 'Visitor', password: body.token }, ip: nextIp() });
    expect(reply.status).toBe(401);
  });
});
