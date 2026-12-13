import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: {
    recordGame: vi.fn(),
    hasGodMode: () => false,
    flush: async () => undefined,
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
import { AUTO_START_HOST_ONLY_ERROR, DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { GUEST_HOST_ONLY_ERROR, newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { DEFAULT_RATE_LIMITS, configureRateLimits, resetJoinBuckets } from './rateLimiter';

/** Auto-start over the socket: the countdown in `state`, Wait (`game:holdAutoStart`), and the start itself. */

const AUTO_START_MS = 400;
const TEST_TIMING = { disconnectGraceMs: 2_000, heartbeatTimeoutMs: 5_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, autoStartMs: AUTO_START_MS };
const TEST_RATE_LIMITS = { eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000, botBurst: 10_000, botsPerMin: 10_000 };
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

type Ack = { ok: boolean; error?: string; roomCode?: string };
type State = { status: string; players: unknown[]; autoStartAt: number | null; autoStartHeld: boolean; serverNow: number };

interface TestClient {
  userId: string;
  states: State[];
  latest(): State | undefined;
  emit(event: string, payload?: unknown): Promise<Ack>;
  close(): void;
}

const secret = resolveJwtSecret(process.env);
const clients: TestClient[] = [];
let server: BingoServer & { port: number };
let url: string;
let seq = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(check: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

async function connectWith(userId: string, token: string): Promise<TestClient> {
  const socket: ClientSocket = connectClient(url, { path: SOCKET_IO_PATH, auth: { token, deviceId: `device-${userId}` }, transports: ['websocket'], forceNew: true, reconnection: false });
  let ready = false;
  const client: TestClient = {
    userId,
    states: [],
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close: () => socket.disconnect(),
  };
  socket.on('session:ready', () => (ready = true));
  socket.on('state', (state: State) => client.states.push(state));
  clients.push(client);
  await waitUntil(() => ready, `${userId} connected`);
  return client;
}

function connect(name: string): Promise<TestClient> {
  seq += 1;
  const userId = `${name}_${seq}`;
  return connectWith(userId, jwt.sign({ userId, username: userId, displayName: name, role: 'player' }, secret));
}

async function partyOf(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', {});
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  const everyone = [host, ...others];
  await waitUntil(() => everyone.every((c) => c.latest()?.players.length === everyone.length), 'everyone seated');
  return roomCode;
}

async function ready(roomCode: string, ...players: TestClient[]): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
}

beforeAll(async () => {
  configureTiming(TEST_TIMING);
  configureRateLimits(TEST_RATE_LIMITS);
  server = await startServer(0, { presenceWatchdogIntervalMs: 25 });
  url = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  resetJoinBuckets();
  await sleep(20);
});

afterAll(async () => {
  await server.close();
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('auto-start over the socket', () => {
  it('everyone ready: every player gets the deadline with serverNow, then the game starts with no Start pressed', async () => {
    const ann = await connect('Ann');
    const bob = await connect('Bob');
    const roomCode = await partyOf(ann, bob);
    expect(ann.latest()).toMatchObject({ autoStartAt: null, autoStartHeld: false });
    await ready(roomCode, ann, bob);
    await waitUntil(() => [ann, bob].every((c) => c.latest()?.autoStartAt !== null), 'countdown everywhere');
    for (const c of [ann, bob]) {
      const state = c.latest()!;
      expect(state.autoStartAt! - state.serverNow).toBeGreaterThan(AUTO_START_MS - 100);
      expect(state.autoStartAt! - state.serverNow).toBeLessThanOrEqual(AUTO_START_MS);
    }
    await waitUntil(() => [ann, bob].every((c) => c.latest()?.status === 'in_progress'), 'game started', AUTO_START_MS + 1_000);
    expect(ann.latest()!.autoStartAt).toBeNull();
  });

  it('un-ready during the countdown: everyone sees it stop, and nothing starts', async () => {
    const ann = await connect('Ann');
    const bob = await connect('Bob');
    const roomCode = await partyOf(ann, bob);
    await ready(roomCode, ann, bob);
    await waitUntil(() => bob.latest()?.autoStartAt !== null, 'countdown');
    expect((await bob.emit('board:unready', { roomCode })).ok).toBe(true);
    await waitUntil(() => [ann, bob].every((c) => c.latest()?.autoStartAt === null), 'stopped everywhere');
    await sleep(AUTO_START_MS + 200);
    expect(ann.latest()!.status).toBe('setup');
  });

  it('Wait: host only; holds the round, everyone sees autoStartHeld, and Start still works', async () => {
    const ann = await connect('Ann');
    const bob = await connect('Bob');
    const roomCode = await partyOf(ann, bob);
    await ready(roomCode, ann, bob);
    expect(await bob.emit('game:holdAutoStart', { roomCode })).toEqual({ ok: false, error: AUTO_START_HOST_ONLY_ERROR });
    expect(await ann.emit('game:holdAutoStart', { roomCode })).toEqual({ ok: true });
    await waitUntil(() => [ann, bob].every((c) => c.latest()?.autoStartHeld === true && c.latest()?.autoStartAt === null), 'held everywhere');
    await sleep(AUTO_START_MS + 200);
    expect(bob.latest()!.status).toBe('setup');
    expect(await ann.emit('game:start', { roomCode })).toEqual({ ok: true });
    await waitUntil(() => bob.latest()?.status === 'in_progress', 'started by hand');
  });

  it('Start now is the normal game:start during the countdown', async () => {
    const ann = await connect('Ann');
    const bob = await connect('Bob');
    const roomCode = await partyOf(ann, bob);
    await ready(roomCode, ann, bob);
    await waitUntil(() => ann.latest()?.autoStartAt !== null, 'countdown');
    expect(await ann.emit('game:start', { roomCode })).toEqual({ ok: true });
    await waitUntil(() => bob.latest()?.status === 'in_progress', 'started');
    const before = bob.states.filter((s) => s.status === 'in_progress').length;
    await sleep(AUTO_START_MS + 200);
    // The countdown didn't fire a second start (no extra state from it).
    expect(bob.states.filter((s) => s.status === 'in_progress').length).toBe(before);
  });

  it('a guest cannot Wait', async () => {
    const ann = await connect('Ann');
    const roomCode = (await ann.emit('party:create', {})).roomCode!;
    const party = partyStore.get(roomCode)!;
    const guestId = newGuestId();
    const { token } = guestTokens.issue({ guestId, displayName: 'Visitor', roomCode: party.roomCode, roomCreatedAt: party.createdAt });
    const guest = await connectWith(guestId, token);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect(await guest.emit('game:holdAutoStart', { roomCode })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
  });
});
