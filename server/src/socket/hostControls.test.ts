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
import { userStore } from '../db/userStore';
import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { GUEST_HOST_ONLY_ERROR } from '../guest/guest.identity';
import { PARTY_CLOSED_ERROR, TRANSFER_AWAY_ERROR, TRANSFER_GUEST_ERROR, TRANSFER_HOST_ONLY_ERROR } from '../party/host.controls';
import { DEFAULT_RATE_LIMITS, RATE_LIMIT_ERROR, configureRateLimits, resetJoinBuckets } from './rateLimiter';
import { GUEST_PASS_ENDED_CODE, PartyClosedEvent, PartyNoticeEvent, PartyRemovedEvent } from './socket';

/** Make host and Close party over the socket. */

const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 2_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000 };
const TEST_RATE_LIMITS = { eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000, botBurst: 10_000, botsPerMin: 10_000 };
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

type Ack = { ok: boolean; error?: string; roomCode?: string; botUserId?: string; present?: boolean; closed?: boolean; message?: string };
type State = { status: string; adminUserId: string; players: { userId: string; quit: boolean }[] };

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  notices: PartyNoticeEvent[];
  closed: PartyClosedEvent[];
  removed: PartyRemovedEvent[];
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
  const socket = connectClient(url, { path: SOCKET_IO_PATH, auth: { token, deviceId: `device-${userId}` }, transports: ['websocket'], forceNew: true, reconnection: false });
  let ready = false;
  const client: TestClient = {
    userId,
    socket,
    states: [],
    notices: [],
    closed: [],
    removed: [],
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close: () => socket.disconnect(),
  };
  socket.on('session:ready', () => (ready = true));
  socket.on('state', (state: State) => client.states.push(state));
  socket.on('party:notice', (event: PartyNoticeEvent) => client.notices.push(event));
  socket.on('party:closed', (event: PartyClosedEvent) => client.closed.push(event));
  socket.on('party:removed', (event: PartyRemovedEvent) => client.removed.push(event));
  clients.push(client);
  await waitUntil(() => ready, `${userId} connected`);
  return client;
}

function connect(name: string): Promise<TestClient> {
  seq += 1;
  const userId = `${name}_${seq}`;
  return connectWith(userId, jwt.sign({ userId, username: userId, displayName: name, role: 'player' }, secret));
}

/** The seat name: the (mocked) user store's display name, the id in capitals. */
function name(client: TestClient): string {
  return client.userId.toUpperCase();
}

function guestToken(roomCode: string, name = 'Visitor'): { guestId: string; token: string } {
  const party = partyStore.get(roomCode)!;
  const guestId = newGuestId();
  const { token } = guestTokens.issue({ guestId, displayName: name, roomCode: party.roomCode, roomCreatedAt: party.createdAt });
  return { guestId, token };
}

/** Host creates, the rest join; resolves once everyone sees everyone. */
async function partyOf(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', {});
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  const everyone = [host, ...others];
  await waitUntil(() => everyone.every((c) => c.latest()?.players.length === everyone.length), 'everyone seated');
  return roomCode;
}

async function startGame(roomCode: string, host: TestClient, players: TestClient[]): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => players.every((c) => c.latest()?.status === 'in_progress'), 'game started');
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
  configureRateLimits(TEST_RATE_LIMITS);
  resetJoinBuckets();
  vi.mocked(userStore.recordGame).mockReset();
  await sleep(20);
});

afterAll(async () => {
  await server.close();
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('party:transferHost', () => {
  it('moves the host, pushes the new state to everyone and posts the notice to the whole room', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const cal = await connect('Cal');
    const roomCode = await partyOf(ben, maya, cal);

    expect(await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).toEqual({ ok: true });
    await waitUntil(() => [ben, maya, cal].every((c) => c.latest()?.adminUserId === maya.userId), 'new host everywhere');
    await waitUntil(() => [ben, maya, cal].every((c) => c.notices.length > 0), 'notice everywhere');
    for (const c of [ben, maya, cal]) expect(c.notices.at(-1)).toEqual({ roomCode, message: `${name(ben)} made ${name(maya)} the host.` });

    // Every host power at once: kick and settings; the old host has none.
    expect((await ben.emit('party:settings', { roomCode, turnSeconds: 15 })).ok).toBe(false);
    expect((await maya.emit('party:settings', { roomCode, turnSeconds: 15 })).ok).toBe(true);
    expect((await ben.emit('party:kick', { roomCode, targetUserId: cal.userId })).ok).toBe(false);
    expect((await maya.emit('party:kick', { roomCode, targetUserId: cal.userId })).ok).toBe(true);
  });

  it('works mid-game, and the new host can end the game', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    await startGame(roomCode, ben, [ben, maya]);

    expect((await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).ok).toBe(true);
    expect((await ben.emit('game:end', { roomCode })).ok).toBe(false);
    expect((await maya.emit('game:end', { roomCode })).ok).toBe(true);
    await waitUntil(() => ben.latest()?.status === 'setup', 'back in setup');
    expect(ben.latest()?.adminUserId).toBe(maya.userId);
  });

  it('refuses a non-host, a guest sender and a guest target', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    const { guestId, token } = guestToken(roomCode, 'Gus');
    const gus = await connectWith(guestId, token);
    expect((await gus.emit('party:join', { roomCode })).ok).toBe(true);

    expect(await maya.emit('party:transferHost', { roomCode, userId: maya.userId })).toEqual({ ok: false, error: TRANSFER_HOST_ONLY_ERROR });
    expect(await gus.emit('party:transferHost', { roomCode, userId: maya.userId })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    expect(await ben.emit('party:transferHost', { roomCode, userId: guestId })).toEqual({ ok: false, error: TRANSFER_GUEST_ERROR });
    expect(partyStore.get(roomCode)!.adminUserId).toBe(ben.userId);
  });

  it('refuses a player whose connection dropped', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    maya.close();
    await waitUntil(() => partyStore.get(roomCode)!.players.get(maya.userId)!.connected === false, 'maya disconnected');
    expect(await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).toEqual({ ok: false, error: TRANSFER_AWAY_ERROR });
  });

  it('is rate limited per account', async () => {
    configureRateLimits({ hostBurst: 2, hostActionsPerMin: 1 });
    resetJoinBuckets();
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    expect((await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).ok).toBe(true);
    expect((await maya.emit('party:transferHost', { roomCode, userId: ben.userId })).ok).toBe(true);
    expect((await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).ok).toBe(true);
    // Ben's two tokens are spent.
    expect((await maya.emit('party:transferHost', { roomCode, userId: ben.userId })).ok).toBe(true);
    expect(await ben.emit('party:transferHost', { roomCode, userId: maya.userId })).toEqual({ ok: false, error: RATE_LIMIT_ERROR });
  });
});

describe('party:close', () => {
  it('mid-game: everyone else hears party:closed with who closed it, the host gets the ack, nothing is recorded', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    await startGame(roomCode, ben, [ben, maya]);

    expect(await ben.emit('party:close', { roomCode })).toEqual({ ok: true });
    await waitUntil(() => maya.removed.length > 0, 'maya removed');
    expect(maya.closed).toEqual([{ roomCode, by: name(ben), byUserId: ben.userId }]);
    expect(maya.removed).toEqual([{ roomCode, reason: 'hostClosed' }]);
    expect(ben.closed).toEqual([]);
    expect(ben.removed).toEqual([]);
    expect(partyStore.get(roomCode)).toBeUndefined();
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
  });

  it('refuses a non-host and a guest; the room stays', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    const { guestId, token } = guestToken(roomCode, 'Gus');
    const gus = await connectWith(guestId, token);
    expect((await gus.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await maya.emit('party:close', { roomCode })).ok).toBe(false);
    expect(await gus.emit('party:close', { roomCode })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    expect(partyStore.get(roomCode)).toBeDefined();
    // The host's socket is still in the room after a refusal of their own.
    expect((await ben.emit('party:close', { roomCode: 'ZZZZ' })).ok).toBe(false);
    const before = ben.states.length;
    expect((await maya.emit('board:randomize', { roomCode })).ok).toBe(true);
    await waitUntil(() => ben.states.length > before, 'host still hears the room');
  });

  it('a player offline when the host closed it hears who closed it on reconnect', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    maya.close();
    expect((await ben.emit('party:close', { roomCode })).ok).toBe(true);
    const back = await connectWith(maya.userId, jwt.sign({ userId: maya.userId, username: maya.userId, displayName: 'Maya', role: 'player' }, secret));
    expect(await back.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: false, closed: true, by: name(ben), message: PARTY_CLOSED_ERROR });
    // Once the record is gone (2 hours, or a server restart) the code is just not found.
    partyStore.clear();
    expect(await back.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: false });
  });

  it('afterwards: join and rejoin say the party was closed, and a presence ping cannot revive it', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    expect((await ben.emit('party:close', { roomCode })).ok).toBe(true);
    await waitUntil(() => maya.removed.length > 0, 'maya removed');

    const zed = await connect('Zed');
    expect(await zed.emit('party:join', { roomCode })).toEqual({ ok: false, error: PARTY_CLOSED_ERROR });
    expect(await maya.emit('party:join', { roomCode })).toEqual({ ok: false, error: PARTY_CLOSED_ERROR });
    expect(await maya.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: false, closed: true, by: name(ben), message: PARTY_CLOSED_ERROR });
    maya.socket.emit('presence:ping', { roomCode });
    ben.socket.emit('presence:ping', {});
    await sleep(100);
    expect(partyStore.get(roomCode)).toBeUndefined();
    expect(await ben.emit('party:close', { roomCode })).toEqual({ ok: false, error: PARTY_CLOSED_ERROR });
  });

  it("ends the room's guest passes: a guest hears it closed and can't reconnect", async () => {
    const ben = await connect('Ben');
    const roomCode = await partyOf(ben);
    const { guestId, token } = guestToken(roomCode, 'Gus');
    const gus = await connectWith(guestId, token);
    expect((await gus.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await ben.emit('party:close', { roomCode })).ok).toBe(true);
    await waitUntil(() => gus.removed.length > 0, 'guest removed');
    expect(gus.closed).toEqual([{ roomCode, by: name(ben), byUserId: ben.userId }]);

    const again = connectClient(url, { path: SOCKET_IO_PATH, auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
    const refusal = await new Promise<{ data?: { code?: string } }>((resolve) => again.on('connect_error', resolve));
    again.close();
    expect(refusal.data?.code).toBe(GUEST_PASS_ENDED_CODE);
  });

  it('releases the bots of a practice room', async () => {
    const ben = await connect('Ben');
    const practice = await ben.emit('party:practice', { level: 'easy' });
    expect(practice.ok).toBe(true);
    await waitUntil(() => server.bots.metrics().active === 1, 'bot playing');
    expect((await ben.emit('party:close', { roomCode: practice.roomCode })).ok).toBe(true);
    await waitUntil(() => server.bots.metrics().active === 0, 'bot released');
    expect(partyStore.get(practice.roomCode)).toBeUndefined();
  });

  it('a room that closes by itself still sends party:closed, with no closer', async () => {
    const ben = await connect('Ben');
    const maya = await connect('Maya');
    const roomCode = await partyOf(ben, maya);
    gameEngine.closeParty(partyStore.get(roomCode)!);
    await waitUntil(() => maya.removed.length > 0 && ben.removed.length > 0, 'both removed');
    expect(maya.closed).toEqual([{ roomCode, by: null, byUserId: null }]);
    expect(maya.removed).toEqual([{ roomCode, reason: 'closed' }]);
  });
});
