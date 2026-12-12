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
import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { DEFAULT_RATE_LIMITS, configureRateLimits, resetJoinBuckets } from './rateLimiter';
import {
  PartyReactionEvent,
  REACTION_BURST,
  REACTION_IDS,
  REACTION_RATE_ERROR,
  REACTION_SEAT_ERROR,
  REACTION_UNKNOWN_ERROR,
  ReactionLimiter,
  isReactionId,
  reactionLimiter,
} from './reactions';

const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 2_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000 };
const TEST_RATE_LIMITS = { eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 };
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

type Ack = { ok: boolean; error?: string; roomCode?: string; botUserId?: string };
type State = { status: string; players: { userId: string; quit: boolean }[] };

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  reactions: PartyReactionEvent[];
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
    reactions: [],
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close: () => socket.disconnect(),
  };
  socket.on('session:ready', () => (ready = true));
  socket.on('state', (state: State) => client.states.push(state));
  socket.on('party:reaction', (event: PartyReactionEvent) => client.reactions.push(event));
  clients.push(client);
  await waitUntil(() => ready, `${userId} connected`);
  return client;
}

function connect(name: string): Promise<TestClient> {
  seq += 1;
  const userId = `${name}_${seq}`;
  return connectWith(userId, jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret));
}

function connectGuest(roomCode: string, name = 'Visitor'): Promise<TestClient> {
  const party = partyStore.get(roomCode)!;
  const guestId = newGuestId();
  const { token } = guestTokens.issue({ guestId, displayName: name, roomCode: party.roomCode, roomCreatedAt: party.createdAt });
  return connectWith(guestId, token);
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
  reactionLimiter.clear();
  resetJoinBuckets();
  await sleep(20);
});

afterAll(async () => {
  await server.close();
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('reaction set', () => {
  it('is the six fixed ids and nothing else', () => {
    expect(REACTION_IDS).toEqual(['clap', 'laugh', 'wow', 'fire', 'party', 'cry']);
    for (const id of REACTION_IDS) expect(isReactionId(id)).toBe(true);
    for (const bad of ['', 'CLAP', 'hello world', '👏', 1, null, undefined, {}, ['clap'], '__proto__', 'toString']) {
      expect(isReactionId(bad)).toBe(false);
    }
  });
});

describe('ReactionLimiter', () => {
  it('allows a burst of 3, then one per second, per player', () => {
    let now = 0;
    const limiter = new ReactionLimiter(() => now);
    expect(Array.from({ length: 4 }, () => limiter.tryTake('a'))).toEqual([true, true, true, false]);
    expect(limiter.tryTake('b')).toBe(true);
    now += 999;
    expect(limiter.tryTake('a')).toBe(false);
    now += 1;
    expect(limiter.tryTake('a')).toBe(true);
    expect(limiter.tryTake('a')).toBe(false);
    now += 10_000;
    expect(Array.from({ length: 4 }, () => limiter.tryTake('a'))).toEqual([true, true, true, false]);
  });

  it('forgets idle players once it holds many', () => {
    let now = 0;
    const limiter = new ReactionLimiter(() => now);
    for (let i = 0; i < 500; i++) limiter.tryTake(`p${i}`);
    expect(limiter.size).toBe(500);
    now += 60_000;
    limiter.tryTake('fresh');
    expect(limiter.size).toBe(1);
  });
});

describe('party:react over the socket', () => {
  it('broadcasts an allowed reaction to everyone in the room, sender included, with the seat name', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);

    const before = Date.now();
    expect(await p2.emit('party:react', { roomCode, emoji: 'fire' })).toEqual({ ok: true });
    await waitUntil(() => host.reactions.length === 1 && p2.reactions.length === 1, 'both hear it');
    const heard = host.reactions[0];
    expect(heard).toEqual({ roomCode, userId: p2.userId, displayName: p2.userId.toUpperCase(), emoji: 'fire', at: expect.any(Number) });
    expect(heard.at).toBeGreaterThanOrEqual(before);
    expect(Object.keys(heard).sort()).toEqual(['at', 'displayName', 'emoji', 'roomCode', 'userId']);
  });

  it('refuses anything outside the set and sends nothing', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);

    for (const emoji of ['hello', '👏', '<b>hi</b>', 42, null, undefined]) {
      expect(await p2.emit('party:react', { roomCode, emoji })).toEqual({ ok: false, error: REACTION_UNKNOWN_ERROR });
    }
    expect(await p2.emit('party:react', { roomCode, emoji: 'clap', text: 'free text' })).toEqual({ ok: true });
    await waitUntil(() => host.reactions.length === 1, 'the one valid reaction');
    await sleep(50);
    expect(host.reactions.map((r) => r.emoji)).toEqual(['clap']);
    expect(host.reactions[0]).not.toHaveProperty('text');
  });

  it('refuses someone not seated in the room, and a room that does not exist', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const outsider = await connect('out');
    const roomCode = await partyOf(host, p2);

    expect(await outsider.emit('party:react', { roomCode, emoji: 'clap' })).toEqual({ ok: false, error: REACTION_SEAT_ERROR });
    expect(await host.emit('party:react', { roomCode: 'NOPE00', emoji: 'clap' })).toEqual({ ok: false, error: REACTION_SEAT_ERROR });
    expect(await host.emit('party:react', { emoji: 'clap' })).toEqual({ ok: false, error: REACTION_SEAT_ERROR });
    await sleep(50);
    expect(host.reactions).toEqual([]);
    expect(p2.reactions).toEqual([]);
  });

  it('broadcasts to that room only', async () => {
    const hostA = await connect('hostA');
    const pA = await connect('pA');
    const hostB = await connect('hostB');
    const pB = await connect('pB');
    const roomA = await partyOf(hostA, pA);
    await partyOf(hostB, pB);

    expect((await pA.emit('party:react', { roomCode: roomA, emoji: 'party' })).ok).toBe(true);
    await waitUntil(() => hostA.reactions.length === 1, 'room A hears it');
    await sleep(50);
    expect(hostB.reactions).toEqual([]);
    expect(pB.reactions).toEqual([]);
  });

  it('lets a guest react in their room, and works in game and on the results screen', async () => {
    const host = await connect('host');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const guest = await connectGuest(roomCode, 'Visitor');
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.players.length === 2, 'guest seated');

    expect(await guest.emit('party:react', { roomCode, emoji: 'laugh' })).toEqual({ ok: true });
    await waitUntil(() => host.reactions.length === 1, 'host hears the guest');
    expect(host.reactions[0]).toMatchObject({ userId: guest.userId, displayName: 'Visitor', emoji: 'laugh' });

    await startGame(roomCode, host, [host, guest]);
    expect(await host.emit('party:react', { roomCode, emoji: 'wow' })).toEqual({ ok: true });
    await waitUntil(() => guest.reactions.length === 2, 'guest hears the host in game');

    // Identical boards: call 1, 2, 3... in turn order until the game ends.
    for (let n = 1; host.latest()!.status === 'in_progress'; n++) {
      const turn = (host.latest() as unknown as { currentTurnUserId: string }).currentTurnUserId;
      const caller = turn === host.userId ? host : guest;
      expect((await caller.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => (host.latest() as unknown as { calledNumbers: number[] }).calledNumbers.includes(n), `call ${n}`);
    }
    await waitUntil(() => guest.latest()?.status === 'finished', 'results screen');
    expect(await guest.emit('party:react', { roomCode, emoji: 'cry' })).toEqual({ ok: true });
    await waitUntil(() => host.reactions.length === 3, 'host hears it on results');
  });

  it('refuses a kicked guest (setup) and a kicked player (in game)', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const guest = await connectGuest(roomCode, 'Visitor');
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await p2.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.players.length === 3, 'all seated');

    expect((await host.emit('party:kick', { roomCode, targetUserId: guest.userId })).ok).toBe(true);
    expect(await guest.emit('party:react', { roomCode, emoji: 'clap' })).toEqual({ ok: false, error: REACTION_SEAT_ERROR });

    const third = await connect('t');
    expect((await third.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.players.length === 3, 'third seated');
    await startGame(roomCode, host, [host, p2, third]);
    expect((await host.emit('party:kick', { roomCode, targetUserId: p2.userId })).ok).toBe(true);
    await waitUntil(() => host.latest()!.players.find((p) => p.userId === p2.userId)?.quit === true, 'p2 kicked mid-game');
    expect(await p2.emit('party:react', { roomCode, emoji: 'clap' })).toEqual({ ok: false, error: REACTION_SEAT_ERROR });
    await sleep(50);
    expect(host.reactions).toEqual([]);
  });

  it('a bot seat never reacts: nobody but people is in the room to send one', async () => {
    const host = await connect('host');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const added = await host.emit('party:addBot', { roomCode, level: 'easy' });
    expect(added.ok).toBe(true);
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    // A token naming a bot id is refused at the handshake, so the only way a bot could react is the server itself.
    await sleep(100);
    expect(host.reactions).toEqual([]);
  });

  it('rate limits per player: 3 in a burst then refused softly, the socket stays connected', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);

    const acks: Ack[] = [];
    for (let i = 0; i < REACTION_BURST + 2; i++) acks.push(await p2.emit('party:react', { roomCode, emoji: 'clap' }));
    expect(acks.slice(0, REACTION_BURST).every((a) => a.ok)).toBe(true);
    expect(acks.slice(REACTION_BURST)).toEqual([
      { ok: false, error: REACTION_RATE_ERROR },
      { ok: false, error: REACTION_RATE_ERROR },
    ]);
    // Another player's bucket is their own.
    expect(await host.emit('party:react', { roomCode, emoji: 'fire' })).toEqual({ ok: true });
    await waitUntil(() => host.reactions.length === REACTION_BURST + 1, 'the allowed ones arrive');
    await sleep(50);
    expect(host.reactions.length).toBe(REACTION_BURST + 1);
    expect(p2.socket.connected).toBe(true);

    await sleep(1_050);
    expect(await p2.emit('party:react', { roomCode, emoji: 'clap' })).toEqual({ ok: true });
  });

  it('stores nothing on the room', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    const before = JSON.stringify(gameEngine.toPublicState(partyStore.get(roomCode)!, host.userId));
    expect((await p2.emit('party:react', { roomCode, emoji: 'clap' })).ok).toBe(true);
    await waitUntil(() => host.reactions.length === 1, 'reaction heard');
    const after = gameEngine.toPublicState(partyStore.get(roomCode)!, host.userId);
    expect(JSON.stringify({ ...after, serverNow: 0 })).toBe(JSON.stringify({ ...JSON.parse(before), serverNow: 0 }));
  });
});
