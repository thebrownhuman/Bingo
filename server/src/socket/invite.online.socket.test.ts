import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: {
    recordGame: vi.fn(),
    hasGodMode: () => false,
    flush: vi.fn(async () => undefined),
    byUsername: (username: string) => ({
      id: username,
      username,
      passwordHash: 'unused',
      displayName: username.toUpperCase(),
      role: 'player',
      tokenVersion: 0,
      mustChangePassword: false,
      games: [],
    }),
  },
}));

import jwt from 'jsonwebtoken';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { BingoServer, SOCKET_IO_PATH, startServer } from '../app';
import { resolveJwtSecret } from '../auth/auth.service';
import { DEFAULT_TIMING, configureTiming } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { DEFAULT_RATE_LIMITS, configureRateLimits, resetJoinBuckets } from './rateLimiter';
import { GUEST_HOST_ONLY_ERROR, newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import type { PushAlert } from '../push/push.service';
import {
  INVITE_FULL_ERROR,
  INVITE_HOST_ONLY_ERROR,
  INVITE_PRACTICE_ERROR,
  INVITE_RATE_ERROR,
  INVITE_SETUP_ONLY_ERROR,
  INVITE_TTL_MS,
  InviteLimiter,
  InviteReceivedEvent,
} from '../invite/invite.online';

/**
 * "Invite everyone online" over real sockets: who may send it, who hears it,
 * what the host learns, the rate limits and when a push alert goes out too.
 * Push sends and the device check are spies; no push service is involved.
 */
const TEST_TIMING = { disconnectGraceMs: 5_000, heartbeatTimeoutMs: 5_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, restoreGraceMs: 5_000 };
const PING_INTERVAL_MS = 50;
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/** Short windows so the limits can be waited out in a test. */
const TEST_LIMITS = { roomWindowMs: 400, hostMax: 2, hostWindowMs: 1_500 };

type Ack = { ok: boolean; error?: string; roomCode?: string; invited?: number; retryAfterMs?: number; [key: string]: unknown };

interface TestClient {
  userId: string;
  invites: InviteReceivedEvent[];
  readyCount: number;
  hidden: boolean;
  status: string | null;
  emit(event: string, payload?: unknown): Promise<Ack>;
  close(): void;
}

const secret = resolveJwtSecret(process.env);
const clients: TestClient[] = [];
let server: (BingoServer & { port: number }) | null = null;
let seq = 0;
const sent: { userId: string; alert: PushAlert }[] = [];
/** Accounts the device check says have a push subscription. */
const withDevice = new Set<string>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(check: () => boolean, label: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

/** A client that pings like the app, reporting `hidden` the way the page would. */
async function connect(name: string, guestOf?: string): Promise<TestClient> {
  seq += 1;
  let userId = `${name}_${seq}`;
  let token = jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret);
  if (guestOf) {
    const party = partyStore.get(guestOf)!;
    userId = newGuestId();
    token = guestTokens.issue({ guestId: userId, displayName: `Guest${seq}`, roomCode: party.roomCode, roomCreatedAt: party.createdAt }).token;
  }
  const socket: ClientSocket = connectClient(`http://127.0.0.1:${server!.port}`, {
    path: SOCKET_IO_PATH,
    auth: { token, deviceId: `device-${userId}` },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  const client: TestClient = {
    userId,
    invites: [],
    readyCount: 0,
    hidden: false,
    status: null,
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close() {
      clearInterval(ping);
      socket.disconnect();
    },
  };
  const ping = setInterval(() => socket.emit('presence:ping', { hidden: client.hidden }), PING_INTERVAL_MS);
  socket.on('invite:received', (event: InviteReceivedEvent) => client.invites.push(event));
  socket.on('state', (state: { status: string }) => (client.status = state.status));
  socket.on('session:ready', () => (client.readyCount += 1));
  clients.push(client);
  await waitUntil(() => client.readyCount > 0, `${userId} connected`);
  return client;
}

async function hide(client: TestClient): Promise<void> {
  client.hidden = true;
  await sleep(PING_INTERVAL_MS * 3);
}

async function room(host: TestClient, others: TestClient[] = [], maxPlayers = 8): Promise<string> {
  const created = await host.emit('party:create', { maxPlayers });
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  return roomCode;
}

async function startGame(host: TestClient, roomCode: string, players: TestClient[]): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => host.status === 'in_progress', 'game started');
}

const invite = (host: TestClient, roomCode: string) => host.emit('party:inviteOnline', { roomCode });

beforeAll(() => {
  configureTiming(TEST_TIMING);
  configureRateLimits({ eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000, botBurst: 10_000, botsPerMin: 10_000 });
});

beforeEach(async () => {
  sent.length = 0;
  withDevice.clear();
  resetJoinBuckets();
  server = await startServer(0, {
    presenceWatchdogIntervalMs: 25,
    bots: { thinkMs: [5, 15], seed: 3, log: () => {} },
    pushSend: (userId, alert) => sent.push({ userId, alert }),
    pushHasDevice: (userId) => withDevice.has(userId),
    inviteLimiter: new InviteLimiter(TEST_LIMITS),
  });
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await server?.close();
  server = null;
  partyStore.clear();
});

afterAll(() => {
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('party:inviteOnline: who may send it', () => {
  it('lets only the host invite: a seated player and a guest are refused', async () => {
    const host = await connect('host');
    const ann = await connect('ann');
    const roomCode = await room(host, [ann]);
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);

    expect(await invite(ann, roomCode)).toEqual({ ok: false, error: INVITE_HOST_ONLY_ERROR });
    expect(await invite(guest, roomCode)).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    expect(await invite(host, 'ZZZZ')).toMatchObject({ ok: false });
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 0 });
  });

  it('refuses a game in progress, a practice room and a full room', async () => {
    const host = await connect('host');
    const ann = await connect('ann');
    const roomCode = await room(host, [ann]);
    await startGame(host, roomCode, [host, ann]);
    expect(await invite(host, roomCode)).toEqual({ ok: false, error: INVITE_SETUP_ONLY_ERROR });

    const solo = await connect('solo');
    const practice = await solo.emit('party:practice', { level: 'easy' });
    expect(practice.ok).toBe(true);
    expect(await invite(solo, practice.roomCode!)).toEqual({ ok: false, error: INVITE_PRACTICE_ERROR });

    const pairHost = await connect('pair');
    const bea = await connect('bea');
    const pairCode = await room(pairHost, [bea], 2);
    expect(await invite(pairHost, pairCode)).toEqual({ ok: false, error: INVITE_FULL_ERROR });
  });
});

describe('party:inviteOnline: who hears it', () => {
  it('reaches idle players, never the sender, guests, players seated here or seated in another room', async () => {
    const host = await connect('host');
    const seated = await connect('seated');
    const roomCode = await room(host, [seated]);
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);

    const gamer = await connect('gamer');
    const rival = await connect('rival');
    const gameCode = await room(gamer, [rival]);
    await startGame(gamer, gameCode, [gamer, rival]);

    const idle = await connect('idle');
    const waiter = await connect('waiter');
    await room(waiter);

    const ack = await invite(host, roomCode);
    // Only a count: no names, ids or anything else about who was asked.
    expect(ack).toEqual({ ok: true, invited: 1 });
    await waitUntil(() => idle.invites.length === 1, 'invite delivered');
    await sleep(50);
    // The waiter sits in another room's setup: Join would only say "already in a room".
    for (const left of [host, seated, guest, gamer, rival, waiter]) expect(left.invites).toEqual([]);

    const event = idle.invites[0];
    expect(event).toEqual({ roomCode, fromName: host.userId.toUpperCase(), fromAvatar: null, expiresAt: expect.any(Number), serverNow: expect.any(Number) });
    // serverNow lets a client with a wrong clock still count down the right time.
    expect(event.expiresAt - event.serverNow).toBe(INVITE_TTL_MS);
    expect(event.serverNow).toBeGreaterThan(Date.now() - 5_000);
    expect(event.serverNow).toBeLessThanOrEqual(Date.now());
    expect(sent).toEqual([]);
  });
});

describe('party:inviteOnline: rate limits', () => {
  it('allows one invite per room per window and a few per host, with retryAfterMs', async () => {
    const host = await connect('host');
    await connect('idle');
    const roomCode = await room(host);

    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 1 });
    const limited = await invite(host, roomCode);
    expect(limited).toMatchObject({ ok: false, error: INVITE_RATE_ERROR });
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect(limited.retryAfterMs).toBeLessThanOrEqual(TEST_LIMITS.roomWindowMs);

    await sleep(limited.retryAfterMs! + 20);
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 1 });

    // Two sent: the per-host cap holds even after the room window passes.
    await sleep(TEST_LIMITS.roomWindowMs + 20);
    const capped = await invite(host, roomCode);
    expect(capped).toMatchObject({ ok: false, error: INVITE_RATE_ERROR });
    expect(capped.retryAfterMs).toBeGreaterThan(0);
    expect(capped.retryAfterMs).toBeLessThanOrEqual(TEST_LIMITS.hostWindowMs);
  });

  it('does not count an invite that reached nobody', async () => {
    const host = await connect('host');
    const roomCode = await room(host);
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 0 });
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 0 });
    await connect('idle');
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 1 });
  });
});

describe('party:inviteOnline: push alerts', () => {
  it('pushes to a hidden page with a device, and only sends the socket event to a visible one', async () => {
    const host = await connect('host');
    const roomCode = await room(host);
    const looking = await connect('looking');
    const away = await connect('away');
    withDevice.add(looking.userId).add(away.userId);
    await hide(away);

    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 2 });
    await waitUntil(() => looking.invites.length === 1 && away.invites.length === 1, 'invites delivered');
    expect(sent).toEqual([
      {
        userId: away.userId,
        alert: {
          title: 'Join a game?',
          body: `${host.userId.toUpperCase()} invites you to room ${roomCode}`,
          tag: `bingo-invite-${roomCode}`,
          url: `/bingo/join/${roomCode}`,
          ttl: 90,
        },
      },
    ]);
  });

  it('sends no push to a hidden page without a device, and still delivers the socket event', async () => {
    const host = await connect('host');
    const roomCode = await room(host);
    const away = await connect('away');
    await hide(away);
    expect(await invite(host, roomCode)).toEqual({ ok: true, invited: 1 });
    await waitUntil(() => away.invites.length === 1, 'invite delivered');
    expect(sent).toEqual([]);
  });
});
