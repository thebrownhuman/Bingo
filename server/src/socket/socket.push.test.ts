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
import { DEFAULT_RATE_LIMITS, configureRateLimits } from './rateLimiter';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import type { PushAlert } from '../push/push.service';

/**
 * Push alerts over real sockets: who counts as "not looking" (page reported
 * hidden, or no connected socket), and that bots and guests never get one.
 * The sender is a spy; no push service is involved.
 */
const TEST_TIMING = { disconnectGraceMs: 5_000, heartbeatTimeoutMs: 5_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, restoreGraceMs: 5_000 };
const PING_INTERVAL_MS = 50;
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

type Ack = { ok: boolean; error?: string; roomCode?: string };
type State = { roomCode: string; status: string; currentTurnUserId: string | null; calledNumbers: number[]; players: { userId: string; ready: boolean }[] };

interface TestClient {
  userId: string;
  states: State[];
  readyCount: number;
  hidden: boolean;
  latest(): State | undefined;
  emit(event: string, payload?: unknown): Promise<Ack>;
  close(): void;
}

const secret = resolveJwtSecret(process.env);
const clients: TestClient[] = [];
let server: (BingoServer & { port: number }) | null = null;
let seq = 0;
const sent: { userId: string; alert: PushAlert }[] = [];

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
    states: [],
    readyCount: 0,
    hidden: false,
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close() {
      clearInterval(ping);
      socket.disconnect();
    },
  };
  const ping = setInterval(() => socket.emit('presence:ping', { hidden: client.hidden }), PING_INTERVAL_MS);
  socket.on('state', (state: State) => client.states.push(state));
  socket.on('session:ready', () => (client.readyCount += 1));
  clients.push(client);
  await waitUntil(() => client.readyCount > 0, `${userId} connected`);
  return client;
}

async function hide(client: TestClient): Promise<void> {
  client.hidden = true;
  await sleep(PING_INTERVAL_MS * 3);
}

async function room(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', { maxPlayers: 8 });
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  return roomCode;
}

async function readyAll(roomCode: string, players: TestClient[]): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
}

async function start(host: TestClient, roomCode: string): Promise<void> {
  await waitUntil(() => !!host.latest()?.players.every((p) => p.ready), 'all ready');
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => host.latest()?.status === 'in_progress', 'game started');
}

const to = (userId: string) => sent.filter((s) => s.userId === userId);

beforeAll(() => {
  configureTiming(TEST_TIMING);
  configureRateLimits({ eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 });
});

beforeEach(async () => {
  sent.length = 0;
  server = await startServer(0, {
    presenceWatchdogIntervalMs: 25,
    bots: { thinkMs: [5, 15], seed: 3, log: () => {} },
    pushSend: (userId, alert) => sent.push({ userId, alert }),
  });
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await server?.close();
  server = null;
});

afterAll(() => {
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('push alerts over sockets', () => {
  it('alerts a player whose page is hidden, not one who is looking, and each turn only once', async () => {
    const host = await connect('host');
    const bob = await connect('bob');
    const roomCode = await room(host, bob);
    await readyAll(roomCode, [host, bob]);
    await hide(bob);
    await start(host, roomCode);
    await waitUntil(() => to(bob.userId).length === 1, 'game started alert');
    expect(to(host.userId)).toEqual([]);
    expect(to(bob.userId)[0].alert).toMatchObject({ title: 'Game started', url: `/bingo/room/${roomCode}`, tag: `bingo-room-${roomCode}` });

    // Play until bob has had two turns of his own after the first.
    let bobTurns = host.latest()!.currentTurnUserId === bob.userId ? 1 : 0;
    let n = 1;
    while (bobTurns < 3) {
      const state = host.latest()!;
      const up = state.currentTurnUserId === bob.userId ? bob : host;
      expect((await up.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => host.latest()!.calledNumbers.includes(n), `call ${n}`);
      n += 1;
      if (host.latest()!.currentTurnUserId === bob.userId) bobTurns += 1;
      await sleep(PING_INTERVAL_MS * 2); // a few pings land on each turn: still one alert
    }
    const turnAlerts = to(bob.userId).filter((s) => s.alert.title === 'Your turn');
    const firstWasBobs = to(bob.userId)[0].alert.body.includes('up first');
    expect(turnAlerts).toHaveLength(firstWasBobs ? 2 : 3);
    expect(to(host.userId)).toEqual([]);
  });

  it('alerts when the page goes hidden during the player\'s turn', async () => {
    const host = await connect('host');
    const bob = await connect('bob');
    const roomCode = await room(host, bob);
    await readyAll(roomCode, [host, bob]);
    await start(host, roomCode);
    if (host.latest()!.currentTurnUserId !== bob.userId) {
      expect((await host.emit('game:call', { roomCode, number: 1 })).ok).toBe(true);
      await waitUntil(() => host.latest()!.currentTurnUserId === bob.userId, 'bob up');
    }
    await sleep(PING_INTERVAL_MS * 2);
    expect(sent).toEqual([]);
    await hide(bob);
    await waitUntil(() => to(bob.userId).length === 1, 'turn alert');
    expect(to(bob.userId)[0].alert.title).toBe('Your turn');
  });

  it('alerts a player with no connected socket', async () => {
    const host = await connect('host');
    const bob = await connect('bob');
    const roomCode = await room(host, bob);
    await readyAll(roomCode, [host, bob]);
    bob.close();
    await sleep(50);
    await start(host, roomCode);
    await waitUntil(() => to(bob.userId).length === 1, 'start alert to the disconnected player');
    expect(to(host.userId)).toEqual([]);
  });

  it('alerts the host when a guest joins while the host is not looking, and never alerts the guest', async () => {
    const host = await connect('host');
    const roomCode = await room(host);
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect(sent).toEqual([]); // host looking

    await hide(host);
    const guest2 = await connect('guest', roomCode);
    guest2.hidden = true;
    expect((await guest2.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => to(host.userId).length === 1, 'guest alert');
    expect(to(host.userId)[0].alert.body).toMatch(/joined room .* as a guest/);

    // Game with the hidden guests: no alerts to them, ever.
    await readyAll(roomCode, [host, guest, guest2]);
    host.hidden = false;
    await sleep(PING_INTERVAL_MS * 3);
    await start(host, roomCode);
    await sleep(100);
    expect(sent.filter((s) => s.userId.startsWith('guest-'))).toEqual([]);
  });

  it('alerts the host once per guest seat, not again when a seated guest rejoins', async () => {
    const host = await connect('host');
    const roomCode = await room(host);
    await hide(host);
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => to(host.userId).length === 1, 'guest alert');

    // Same guest opens the invite link again: same seat, no second alert.
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    await sleep(100);
    expect(to(host.userId)).toHaveLength(1);
  });

  it('never alerts a bot seat', async () => {
    const host = await connect('host');
    const practice = await host.emit('party:practice', { level: 'easy' });
    const roomCode = practice.roomCode!;
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    await readyAll(roomCode, [host]);
    await start(host, roomCode);
    await hide(host);
    await sleep(300);
    expect(sent.every((s) => s.userId === host.userId)).toBe(true);
    expect(sent.some((s) => s.userId.startsWith('bot-'))).toBe(false);
  });
});
