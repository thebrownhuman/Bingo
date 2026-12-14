import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** tokenVersion per username; tests bump it to revoke a user's tokens. */
const { tokenVersions } = vi.hoisted(() => ({ tokenVersions: new Map<string, number>() }));
vi.mock('../db/userStore', () => ({
  userStore: {
    recordGame: vi.fn(),
    hasGodMode: () => false,
    flush: async () => undefined,
    // Every username "exists"; the socket handshake loads it to check tv.
    byUsername: (username: string) => ({
      id: username,
      username,
      passwordHash: 'unused',
      displayName: username.toUpperCase(),
      role: 'player',
      tokenVersion: tokenVersions.get(username) ?? 0,
      mustChangePassword: false,
      games: [],
    }),
  },
}));

import jwt from 'jsonwebtoken';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { BingoServer, SOCKET_IO_PATH, startServer } from '../app';
import { resolveJwtSecret } from '../auth/auth.service';
import { DEFAULT_TIMING, QUIT_REJOIN_ERROR, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { RATE_LIMIT_ERROR, configureRateLimits, resetJoinBuckets } from './rateLimiter';
import { GUEST_CREATE_ERROR, GUEST_HOST_ONLY_ERROR, GUEST_OTHER_ROOM_ERROR, newGuestId } from '../guest/guest.identity';
import { BOT_SPEED_ERROR, SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR, TURN_SECONDS_ERROR } from '../party/room.settings';
import { guestTokens } from '../guest/guest.token';
import { GUEST_PASS_ENDED_CODE } from './socket';
import { SERIES_LOCKED_ERROR, SERIES_SETTING_ERROR } from '../party/series';

/** Integration clients ping every 50ms, far above the real client's 2s, so the default limits are lifted here and lowered per test. */
const TEST_RATE_LIMITS = { eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 };

/**
 * Boots the real HTTP + Socket.IO server in-process on an ephemeral port and
 * drives it with real socket.io clients. Timeouts are shortened so presence
 * and grace behaviour can be observed in well under a second.
 */
const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 200, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000 };
const PING_INTERVAL_MS = 50;

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/** 22..25 on the main diagonal: with 1..21 called this board has at most 2 lines, while IDENTITY reaches 5 on call 21. */
const LOSER = (() => {
  const layout: number[] = [];
  const high = new Map([[0, 22], [6, 23], [12, 24], [18, 25]]);
  let next = 1;
  for (let i = 0; i < 25; i++) layout.push(high.get(i) ?? next++);
  return layout;
})();

type Ack = { ok: boolean; error?: string; roomCode?: string; [key: string]: unknown };
type State = {
  roomCode: string;
  adminUserId: string;
  status: string;
  players: { userId: string; connected: boolean; away: boolean; quit: boolean; linesCompleted: number }[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  calls: { number: number; byUserId: string; auto: boolean; at: number }[];
  winnerUserIds: string[];
  yourLayout: (number | null)[];
  turnEndsAt: number | null;
  serverNow: number;
};
type Removed = { roomCode: string; reason: string };

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  events: string[];
  removed: Removed[];
  ended: unknown[];
  latest(): State | undefined;
  emit(event: string, payload?: unknown): Promise<Ack>;
  startPinging(): void;
  stopPinging(): void;
  close(): void;
}

let server: BingoServer & { port: number };
let url: string;
const clients: TestClient[] = [];
let userSeq = 0;
const secret = resolveJwtSecret(process.env);

/** Fresh user ids per test so module-level registries never carry state across tests. */
function newUserId(name: string): string {
  userSeq += 1;
  return `${name}_${userSeq}`; // always 3+ chars, a valid username
}

function tokenFor(userId: string): string {
  return jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret);
}

async function waitUntil(check: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Connects as `userId` and resolves once the server says whether this is the active session. */
async function connect(
  userId: string,
  { ping = true, deviceId, token = tokenFor(userId) }: { ping?: boolean; deviceId?: string; token?: string } = {}
): Promise<TestClient> {
  const socket = connectClient(url, {
    path: SOCKET_IO_PATH,
    auth: deviceId ? { token, deviceId } : { token },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  const client: TestClient = {
    userId,
    socket,
    states: [],
    events: [],
    removed: [],
    ended: [],
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    startPinging() {
      this.stopPinging();
      // Mirrors the client app: room-less pings from whatever screen it's on.
      pingTimer = setInterval(() => socket.emit('presence:ping', {}), PING_INTERVAL_MS);
    },
    stopPinging() {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = undefined;
    },
    close() {
      this.stopPinging();
      socket.disconnect();
    },
  };
  socket.on('state', (state: State) => client.states.push(state));
  for (const event of ['session:ready', 'session:conflict', 'session:kicked', 'party:closed', 'party:kicked', 'party:resume', 'disconnect']) {
    socket.on(event, () => client.events.push(event));
  }
  socket.on('party:removed', (payload: Removed) => client.removed.push(payload));
  socket.on('game:ended', (payload: unknown) => client.ended.push(payload));
  clients.push(client);
  await waitUntil(() => client.events.includes('session:ready') || client.events.includes('session:conflict'), `${userId} session`);
  if (ping) client.startPinging();
  return client;
}

/** Host creates, the rest join; resolves with the room code once everyone sees all players. */
async function partyOf(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', {});
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) {
    expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  }
  const everyone = [host, ...others];
  await waitUntil(() => everyone.every((c) => c.latest()?.players.length === everyone.length), 'everyone sees all players');
  return roomCode;
}

async function readyAndStart(roomCode: string, host: TestClient, layouts: Map<TestClient, number[]>): Promise<void> {
  for (const [client, layout] of layouts) {
    expect((await client.emit('board:set', { roomCode, layout })).ok).toBe(true);
    expect((await client.emit('board:ready', { roomCode })).ok).toBe(true);
  }
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  const everyone = [...layouts.keys()];
  await waitUntil(() => everyone.every((c) => c.latest()?.status === 'in_progress'), 'game started for everyone');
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
  configureTiming(TEST_TIMING);
  configureRateLimits(TEST_RATE_LIMITS);
  resetJoinBuckets();
  await sleep(20);
});

afterAll(async () => {
  await server.close();
  configureTiming(DEFAULT_TIMING);
});

describe('socket integration: full game with 3 clients', () => {
  it('create → join → boards → ready → start → calls in turn order → everyone sees marks → winner', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const all = [host, p2, p3];
    const roomCode = await partyOf(host, p2, p3);

    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));

    const byId = new Map(all.map((c) => [c.userId, c]));
    for (let n = 1; host.latest()!.status === 'in_progress'; n++) {
      const turnUserId = host.latest()!.currentTurnUserId!;
      expect((await byId.get(turnUserId)!.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => all.every((c) => c.latest()!.calledNumbers.length === n), `everyone sees call ${n}`);
      // Every client's own board reflects the marks.
      for (const c of all) expect(c.latest()!.calledNumbers).toContain(n);
      // Out-of-turn calls are rejected.
      if (host.latest()!.status === 'in_progress') {
        const notUp = all.find((c) => c.userId !== host.latest()!.currentTurnUserId)!;
        const rejected = await notUp.emit('game:call', { roomCode, number: 25 });
        expect(rejected).toEqual({ ok: false, error: 'Not your turn.' });
      }
    }

    for (const c of all) {
      expect(c.latest()!.status).toBe('finished');
      expect(c.latest()!.winnerUserIds).toEqual([host.userId]);
      expect(c.latest()!.calledNumbers).toHaveLength(21);
    }
    expect(host.latest()!.players.find((p) => p.userId === host.userId)!.linesCompleted).toBeGreaterThanOrEqual(5);
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith(host.userId, expect.objectContaining({ won: true }));
  });
});

describe('socket integration: session conflict', () => {
  it('a second socket for the same account cannot act until it takes over', async () => {
    const userId = newUserId('dup');
    const first = await connect(userId);
    const second = await connect(userId, { ping: false });
    expect(first.events).toContain('session:ready');
    expect(second.events).toContain('session:conflict');

    expect(await second.emit('party:create', {})).toEqual({ ok: false, error: 'This account is active on another device.' });
    expect(partyStore.all()).toHaveLength(0);
    expect((await first.emit('party:create', {})).ok).toBe(true);
  });
});

describe('socket integration: leaving during setup', () => {
  it('party:leave removes the player without a loss and stops their updates', async () => {
    const host = await connect(newUserId('host'));
    const leaver = await connect(newUserId('p'));
    const roomCode = await partyOf(host, leaver);

    expect(await leaver.emit('party:leave', { roomCode })).toEqual({ ok: true });
    await waitUntil(() => host.latest()!.players.length === 1, 'host sees the player leave');
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalledWith(leaver.userId, expect.anything());

    const leaverStateCount = leaver.states.length;
    await host.emit('board:randomize', { roomCode });
    await sleep(50);
    expect(leaver.states.length).toBe(leaverStateCount);

    // Free to start or join another party now.
    expect((await leaver.emit('party:create', {})).ok).toBe(true);
  });

  it('is refused once the game is in progress', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
    expect(await p2.emit('party:leave', { roomCode })).toEqual({ ok: false, error: 'Use Quit to leave a game in progress.' });
  });

  it('host leaving hands the host role to the next player', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);

    expect((await host.emit('party:leave', { roomCode })).ok).toBe(true);
    await waitUntil(() => [p2, p3].every((c) => c.latest()!.adminUserId === p2.userId), 'p2 becomes host');
    expect(p3.latest()!.players.map((p) => p.userId)).toEqual([p2.userId, p3.userId]);
  });
});

describe('socket integration: host disconnect', () => {
  it('marks the host away as soon as the socket drops, then migrates the host role after grace', async () => {
    // Long heartbeat timeout: only the socket's own disconnect can flag the host here.
    configureTiming({ heartbeatTimeoutMs: 60_000 });
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);

    host.close();
    await waitUntil(
      () => p2.latest()!.players.find((p) => p.userId === host.userId)?.connected === false,
      'host shown as disconnected',
      150
    );
    await waitUntil(() => [p2, p3].every((c) => c.latest()!.adminUserId === p2.userId), 'p2 becomes host', 1_000);
    expect(partyStore.get(roomCode)).toBeDefined();
    expect(p2.events).not.toContain('party:closed');
    // New host can run the party.
    expect((await p2.emit('board:randomize', { roomCode })).ok).toBe(true);
  });

  it('host quitting mid-game hands the host role on and the game continues', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));

    expect((await host.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => p3.latest()!.adminUserId === p2.userId, 'p2 becomes host');
    expect(p3.latest()!.status).toBe('in_progress');
  });
});

describe('socket integration: presence from any screen', () => {
  it('room-less pings keep a mid-game player in, even from a fresh socket that never re-joined the room', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));

    // p2 reloads and sits on the lobby: new socket, no party:join, just pings.
    p2.close();
    const p2Lobby = await connect(p2.userId);
    expect(p2Lobby.events).toContain('party:resume');

    await sleep(TEST_TIMING.disconnectGraceMs + TEST_TIMING.heartbeatTimeoutMs + 200);
    const p2Server = partyStore.get(roomCode)!.players.get(p2.userId)!;
    expect(p2Server.quit).toBe(false);
    expect(p2Server.connected).toBe(true);
    expect(host.latest()!.status).toBe('in_progress');
    // The ping put the new socket back in the room, so it keeps getting state (lobby banner).
    await waitUntil(() => p2Lobby.latest()?.roomCode === roomCode, 'lobby socket receives party state');
  });

  it('a player who stops pinging goes away (not quit), is auto-called on their turn, and pinging again brings them back', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    const byId = new Map([host, p2, p3].map((c) => [c.userId, c]));
    const p3Seen = () => host.latest()!.players.find((p) => p.userId === p3.userId)!;

    p3.stopPinging();
    await waitUntil(() => p3Seen().away, 'p3 away after grace', 1_500);
    expect(p3Seen().quit).toBe(false);
    expect(p3Seen().connected).toBe(false);
    expect(host.latest()!.status).toBe('in_progress');

    // Play on until the server has called for p3 (turn timeout is 60s here, so only the away delay can do it).
    const deadline = Date.now() + 2_000;
    while (!host.latest()!.calls.some((c) => c.byUserId === p3.userId && c.auto)) {
      if (Date.now() > deadline) throw new Error('p3 was never auto-called');
      const state = host.latest()!;
      if (state.currentTurnUserId === p3.userId) {
        await sleep(10);
        continue;
      }
      const next = IDENTITY.find((n) => !state.calledNumbers.includes(n))!;
      expect((await byId.get(state.currentTurnUserId!)!.emit('game:call', { roomCode, number: next })).ok).toBe(true);
      await waitUntil(() => host.latest()!.calledNumbers.length > state.calledNumbers.length, `call ${next} seen`);
    }
    expect(p3Seen().quit).toBe(false);
    expect(partyStore.get(roomCode)!.turnOrder).toContain(p3.userId);

    p3.startPinging();
    await waitUntil(() => !p3Seen().away && p3Seen().connected, 'p3 back after pinging again');
  });
});

describe('socket integration: host ends the game', () => {
  it('only the host, only in progress; back to setup with game:ended, no history, quitters dropped', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    const byId = new Map([host, p2, p3].map((c) => [c.userId, c]));

    const up = byId.get(host.latest()!.currentTurnUserId!)!;
    expect((await up.emit('game:call', { roomCode, number: 1 })).ok).toBe(true);
    expect((await p3.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()!.players.find((p) => p.userId === p3.userId)!.quit, 'p3 quit seen');
    expect(host.latest()!.calls).toEqual([expect.objectContaining({ number: 1, byUserId: up.userId, auto: false })]);

    expect(await p2.emit('game:end', { roomCode })).toEqual({ ok: false, error: 'Only the host can end the game.' });
    vi.mocked(userStore.recordGame).mockClear();
    expect(await host.emit('game:end', { roomCode })).toEqual({ ok: true });

    await waitUntil(() => [host, p2].every((c) => c.ended.length === 1), 'game:ended reaches the room');
    for (const c of [host, p2]) {
      expect(c.ended[0]).toEqual({ roomCode, byUserId: host.userId });
      const state = c.latest()!;
      expect(state.status).toBe('setup');
      expect(state.currentTurnUserId).toBeNull();
      expect(state.calledNumbers).toEqual([]);
      expect(state.calls).toEqual([]);
      expect(state.winnerUserIds).toEqual([]);
      expect(state.turnEndsAt).toBeNull();
      expect(state.players.map((p) => p.userId)).toEqual([host.userId, p2.userId]);
      expect(state.yourLayout.every((n) => n === null)).toBe(true);
    }
    await waitUntil(() => p3.removed.length === 1, 'quitter dropped');
    expect(p3.removed[0]).toEqual({ roomCode, reason: 'ended' });
    await sleep(30);
    expect(p3.ended).toEqual([]);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();

    expect(await host.emit('game:end', { roomCode })).toEqual({ ok: false, error: 'There is no game in progress to end.' });
    expect(await host.emit('game:end', { roomCode: 'ZZZZ' })).toEqual({ ok: false, error: 'Room not found.' });
    // The same room plays again.
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
  });
});

/** Emits with a raw (possibly non-function) ack and resolves after a short pause, for malformed-input probes. */
async function emitRaw(client: TestClient, event: string, ...args: unknown[]): Promise<void> {
  client.socket.emit(event, ...args);
  await sleep(20);
}

describe('hardening: malformed input never takes the server down', () => {
  it('survives bad ping payloads, non-function acks and wrong types, then keeps serving', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);

    await emitRaw(host, 'presence:ping', { roomCode: 5 });
    await emitRaw(host, 'presence:ping', { roomCode: { toUpperCase: 1 } });
    await emitRaw(host, 'presence:ping', 5);
    await emitRaw(host, 'presence:ping', null);
    await emitRaw(host, 'presence:ping', 'ABCD', 'not-a-function');
    await emitRaw(p2, 'party:join', { roomCode }, 'x');
    await emitRaw(p2, 'party:join', { roomCode: 5 }, 42);
    await emitRaw(p2, 'party:create', 'garbage', { not: 'a function' });
    await emitRaw(host, 'board:set', { roomCode, layout: 'nope' }, 'x');
    await emitRaw(host, 'game:call', { roomCode: [], number: {} }, 'x');
    await emitRaw(host, 'party:kick', { roomCode: 7, targetUserId: { a: 1 } }, null);
    await emitRaw(host, 'party:leave', { roomCode: 9 }, 'x');

    expect(await p2.emit('party:join', { roomCode: 5 })).toEqual({ ok: false, error: 'Room not found or not joinable.' });
    expect(await host.emit('board:set', { roomCode: { x: 1 }, layout: IDENTITY })).toEqual({ ok: false, error: 'Room not found.' });

    // Still alive: the same sockets play on, and a brand-new connection works.
    expect((await host.emit('board:randomize', { roomCode })).ok).toBe(true);
    const fresh = await connect(newUserId('fresh'));
    expect((await fresh.emit('party:create', {})).ok).toBe(true);
    expect((await (await fetch(`${url}/api/health`)).json()).ok).toBe(true);
    errors.mockRestore();
  });

  it('drops a connection that sends a frame over the 16 KB buffer limit, and the server stays up', async () => {
    const big = await connect(newUserId('big'));
    big.socket.emit('board:set', { roomCode: 'ABCD', layout: 'x'.repeat(20_000) });
    await waitUntil(() => big.events.includes('disconnect'), 'oversized sender disconnected');
    const after = await connect(newUserId('after'));
    expect((await after.emit('party:create', {})).ok).toBe(true);
  });
});

describe('hardening: rate limits', () => {
  it('drops events past the per-socket burst with an error ack', async () => {
    configureRateLimits({ eventBurst: 3, eventsPerSec: 0.001 });
    const c = await connect(newUserId('spam'), { ping: false });
    const acks = [];
    for (let i = 0; i < 5; i++) acks.push(await c.emit('board:randomize', { roomCode: 'ZZZZ' }));
    expect(acks.slice(0, 3).every((a) => a.error === 'Room not found.')).toBe(true);
    expect(acks.slice(3)).toEqual([
      { ok: false, error: RATE_LIMIT_ERROR },
      { ok: false, error: RATE_LIMIT_ERROR },
    ]);
  });

  it('limits party:join per account, across reconnects', async () => {
    configureRateLimits({ joinBurst: 2, joinsPerMin: 0.001 });
    resetJoinBuckets();
    const userId = newUserId('joiner');
    const first = await connect(userId);
    expect((await first.emit('party:join', { roomCode: 'ZZZZ' })).error).toBe('Room not found or not joinable.');
    first.close();
    await sleep(30);
    const second = await connect(userId);
    expect((await second.emit('party:join', { roomCode: 'ZZZZ' })).error).toBe('Room not found or not joinable.');
    expect(await second.emit('party:join', { roomCode: 'ZZZZ' })).toEqual({ ok: false, error: RATE_LIMIT_ERROR });
  });
});

describe('hardening: generic join error', () => {
  it('missing, started and full rooms all give the same message', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const late = await connect(newUserId('late'));
    const roomCode = await partyOf(host, p2);
    const generic = { ok: false, error: 'Room not found or not joinable.' };
    expect(await late.emit('party:join', { roomCode: 'ZZZZ' })).toEqual(generic);
    expect(await late.emit('party:join', {})).toEqual(generic);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
    expect(await late.emit('party:join', { roomCode })).toEqual(generic);

    const small = await connect(newUserId('small'));
    const created = await small.emit('party:create', { maxPlayers: 2 });
    expect((await (await connect(newUserId('fill'))).emit('party:join', { roomCode: created.roomCode })).ok).toBe(true);
    expect(await late.emit('party:join', { roomCode: created.roomCode })).toEqual(generic);
  });
});

describe('hardening: deviceId session takeover', () => {
  it('the same deviceId takes over silently and the old socket is dropped', async () => {
    const userId = newUserId('dev');
    const first = await connect(userId, { deviceId: 'device-a' });
    const second = await connect(userId, { deviceId: 'device-a' });
    expect(second.events).toContain('session:ready');
    expect(second.events).not.toContain('session:conflict');
    await waitUntil(() => first.events.includes('disconnect'), 'old socket dropped');
    expect(first.events).not.toContain('session:kicked');
    expect((await second.emit('party:create', {})).ok).toBe(true);
  });

  it('a different or missing deviceId still gets session:conflict', async () => {
    const userId = newUserId('dev');
    await connect(userId, { deviceId: 'device-a' });
    const other = await connect(userId, { deviceId: 'device-b', ping: false });
    const none = await connect(userId, { ping: false });
    expect(other.events).toEqual(['session:conflict']);
    expect(none.events).toEqual(['session:conflict']);
  });

  it('a waiting socket gets session:ready once the active one disconnects', async () => {
    const userId = newUserId('dev');
    const first = await connect(userId);
    const waiting = await connect(userId, { ping: false });
    expect(waiting.events).toEqual(['session:conflict']);
    first.close();
    await waitUntil(() => waiting.events.includes('session:ready'), 'waiting socket promoted');
    expect((await waiting.emit('party:create', {})).ok).toBe(true);
  });
});

describe('hardening: a seat that left the game in progress cannot party:join back in', () => {
  it('a player kicked mid-game is refused with a clear error and gets no state', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    expect((await host.emit('party:kick', { roomCode, targetUserId: p3.userId })).ok).toBe(true);
    await waitUntil(() => p3.removed.length === 1, 'kicked player told');

    const count = p3.states.length;
    const ack = await p3.emit('party:join', { roomCode });
    expect(ack).toEqual({ ok: false, error: QUIT_REJOIN_ERROR });
    await host.emit('board:randomize', { roomCode });
    await sleep(50);
    expect(p3.states.length).toBe(count);
    expect(partyStore.get(roomCode)!.players.get(p3.userId)).toMatchObject({ quit: true });
  });

  it('a player who quit mid-game is refused the same way', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    expect((await p2.emit('game:quit', { roomCode })).ok).toBe(true);
    expect(await p2.emit('party:join', { roomCode })).toEqual({ ok: false, error: QUIT_REJOIN_ERROR });
  });

  it('after the host ends the game, the kicked player may join again', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    expect((await host.emit('party:kick', { roomCode, targetUserId: p3.userId })).ok).toBe(true);
    expect((await host.emit('game:end', { roomCode })).ok).toBe(true);
    expect((await p3.emit('party:join', { roomCode })).ok).toBe(true);
  });
});

describe('hardening: party:removed and room hygiene', () => {
  it('a setup kick sends party:removed and stops room traffic', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    expect((await host.emit('party:kick', { roomCode, targetUserId: p2.userId })).ok).toBe(true);
    await waitUntil(() => p2.removed.length === 1, 'kicked player told');
    expect(p2.removed[0]).toEqual({ roomCode, reason: 'kicked' });
    const count = p2.states.length;
    await host.emit('board:randomize', { roomCode });
    await sleep(50);
    expect(p2.states.length).toBe(count);
  });

  it('a restart drop sends party:removed with reason restart', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    expect((await p3.emit('game:quit', { roomCode })).ok).toBe(true);
    expect((await p2.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()!.status === 'finished', 'host wins');
    expect((await host.emit('game:restart', { roomCode })).ok).toBe(true);
    await waitUntil(() => p3.removed.length === 1 && p2.removed.length === 1, 'quitters told');
    expect(p3.removed[0]).toEqual({ roomCode, reason: 'restart' });
  });

  it('a setup disconnect timeout sends party:removed with reason timeout to a half-open socket', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    p2.stopPinging(); // socket stays open, heartbeat goes stale
    await waitUntil(() => p2.removed.length === 1, 'stale player removed', 1_500);
    expect(p2.removed[0]).toEqual({ roomCode, reason: 'timeout' });
  });

  it('the last player leaving does not get party:closed', async () => {
    const solo = await connect(newUserId('solo'));
    const created = await solo.emit('party:create', {});
    expect(await solo.emit('party:leave', { roomCode: created.roomCode })).toEqual({ ok: true });
    await sleep(50);
    expect(partyStore.get(created.roomCode!)).toBeUndefined();
    expect(solo.events).not.toContain('party:closed');
    expect(solo.removed).toEqual([]);
  });

  it('creating a party after a finished game leaves the old room; others get party:closed once', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
    expect((await p2.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()!.status === 'finished', 'finished');

    const created = await host.emit('party:create', {});
    expect(created.ok).toBe(true);
    // p2 quit, so nobody can take over: the old party closes, once.
    await waitUntil(() => p2.events.includes('party:closed'), 'old party closed');
    await sleep(50);
    expect(p2.events.filter((e) => e === 'party:closed')).toHaveLength(1);
    expect(p2.removed).toEqual([{ roomCode, reason: 'closed' }]);
    expect(host.events).not.toContain('party:closed');
    expect(partyStore.get(roomCode)).toBeUndefined();
    expect(host.latest()!.roomCode).toBe(created.roomCode);
  });

  it('joining elsewhere after quitting stops traffic from the old game', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));
    expect((await p3.emit('game:quit', { roomCode })).ok).toBe(true);

    const other = await connect(newUserId('other'));
    const created = await other.emit('party:create', {});
    expect((await p3.emit('party:join', { roomCode: created.roomCode })).ok).toBe(true);
    await sleep(30);
    const before = p3.states.filter((s) => s.roomCode === roomCode).length;
    const up = [host, p2].find((c) => c.userId === host.latest()!.currentTurnUserId)!;
    expect((await up.emit('game:call', { roomCode, number: 1 })).ok).toBe(true);
    await sleep(50);
    expect(p3.states.filter((s) => s.roomCode === roomCode).length).toBe(before);
  });

  it('state carries serverNow alongside turnEndsAt', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
    const state = host.latest()!;
    expect(typeof state.serverNow).toBe('number');
    expect(Math.abs(state.serverNow - Date.now())).toBeLessThan(1_000);
    expect(state.turnEndsAt! - state.serverNow).toBeGreaterThan(0);
  });
});

describe('guests over the socket', () => {
  /** Mints a pass for `roomCode` the way POST /api/guest/join does, and connects with it. */
  async function connectGuest(roomCode: string, name = 'Visitor'): Promise<TestClient> {
    const party = partyStore.get(roomCode)!;
    const guestId = newGuestId();
    const { token } = guestTokens.issue({ guestId, displayName: name, roomCode: party.roomCode, roomCreatedAt: party.createdAt });
    return connect(guestId, { token });
  }

  /** Tries a handshake and resolves with the connect_error, or null if it connected. */
  function handshake(token: string): Promise<{ message: string; data?: { code?: string } } | null> {
    const socket = connectClient(url, { path: SOCKET_IO_PATH, auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
    return new Promise((resolve) => {
      socket.on('connect', () => {
        socket.disconnect();
        resolve(null);
      });
      socket.on('connect_error', (err: Error & { data?: { code?: string } }) => {
        socket.disconnect();
        resolve({ message: err.message, data: err.data });
      });
    });
  }

  it('a guest joins the room their pass names, shows as a guest, and plays a game to the end; nothing is recorded for them', async () => {
    const host = await connect(newUserId('host'));
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const guest = await connectGuest(roomCode);
    expect(await guest.emit('party:join', { roomCode: roomCode.toLowerCase() })).toMatchObject({ ok: true });
    await waitUntil(() => host.latest()?.players.length === 2, 'host sees the guest');
    const seat = host.latest()!.players.find((p) => p.userId === guest.userId) as unknown as { guest: boolean; displayName: string };
    expect(seat.guest).toBe(true);
    expect(seat.displayName).toBe('Visitor');

    await readyAndStart(roomCode, host, new Map([[host, LOSER], [guest, IDENTITY]]));
    const byId = new Map([host, guest].map((c) => [c.userId, c]));
    for (let n = 1; host.latest()!.status === 'in_progress'; n++) {
      const turn = host.latest()!.currentTurnUserId!;
      expect((await byId.get(turn)!.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => host.latest()!.calledNumbers.length === n, `call ${n}`);
    }
    expect(host.latest()!.winnerUserIds).toEqual([guest.userId]);
    const recorded = vi.mocked(userStore.recordGame).mock.calls.map(([id]) => id);
    expect(recorded).toContain(host.userId);
    expect(recorded).not.toContain(guest.userId);
  });

  it('a guest cannot create a room', async () => {
    const host = await connect(newUserId('host'));
    const { roomCode } = await host.emit('party:create', {});
    const guest = await connectGuest(roomCode!);
    expect(await guest.emit('party:create', {})).toEqual({ ok: false, error: GUEST_CREATE_ERROR });
    expect(partyStore.all()).toHaveLength(1);
  });

  it("a guest's pass is refused for any other room, on join and on rejoin", async () => {
    const host = await connect(newUserId('host'));
    const other = await connect(newUserId('host'));
    const { roomCode } = await host.emit('party:create', {});
    const { roomCode: otherRoom } = await other.emit('party:create', {});
    const guest = await connectGuest(roomCode!);
    expect(await guest.emit('party:join', { roomCode: otherRoom })).toEqual({ ok: false, error: GUEST_OTHER_ROOM_ERROR });
    expect(partyStore.get(otherRoom!)!.players.has(guest.userId)).toBe(false);
    expect(await guest.emit('party:rejoin', { roomCode: otherRoom })).toMatchObject({ ok: true, present: false });
  });

  it('a guest cannot use host actions, even on their own room', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    const guest = await connectGuest(roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    for (const event of ['game:start', 'game:restart', 'game:end', 'party:settings']) {
      expect(await guest.emit(event, { roomCode })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    }
    expect(await guest.emit('party:kick', { roomCode, targetUserId: p2.userId })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    expect(partyStore.get(roomCode)!.players.has(p2.userId)).toBe(true);
  });

  it('a guest cannot change room settings', async () => {
    const host = await connect(newUserId('host'));
    const { roomCode } = await host.emit('party:create', {});
    const guest = await connectGuest(roomCode!);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect(await guest.emit('party:settings', { roomCode, turnSeconds: 15 })).toEqual({ ok: false, error: GUEST_HOST_ONLY_ERROR });
    expect(partyStore.get(roomCode!)!.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
  });

  it('the host can kick a guest mid-game; the guest cannot party:join back in until the game ends', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2);
    const guest = await connectGuest(roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.players.length === 3, 'host sees the guest');
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [guest, LOSER]]));
    expect((await host.emit('party:kick', { roomCode, targetUserId: guest.userId })).ok).toBe(true);
    await waitUntil(() => guest.removed.some((r) => r.reason === 'kicked'), 'guest told they were kicked');
    expect(await guest.emit('party:join', { roomCode })).toEqual({ ok: false, error: QUIT_REJOIN_ERROR });
  });

  it('when the host leaves a room of only guests, the room closes for them', async () => {
    const host = await connect(newUserId('host'));
    const { roomCode } = await host.emit('party:create', {});
    const guest = await connectGuest(roomCode!);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await host.emit('party:leave', { roomCode })).ok).toBe(true);
    await waitUntil(() => guest.removed.some((r) => r.reason === 'closed') || guest.events.includes('party:closed'), 'guest told the room closed');
    expect(partyStore.get(roomCode!)).toBeUndefined();
  });

  it('a pass for a room that is gone is refused at the handshake, also when a new room reuses the code', async () => {
    const host = await connect(newUserId('host'));
    const { roomCode } = await host.emit('party:create', {});
    const party = partyStore.get(roomCode!)!;
    const { token } = guestTokens.issue({ guestId: newGuestId(), displayName: 'Visitor', roomCode: party.roomCode, roomCreatedAt: party.createdAt });
    expect(await handshake(token)).toBeNull();
    // Same code, different room instance.
    const { token: stale } = guestTokens.issue({ guestId: newGuestId(), displayName: 'Visitor', roomCode: party.roomCode, roomCreatedAt: party.createdAt - 1 });
    expect((await handshake(stale))?.data?.code).toBe(GUEST_PASS_ENDED_CODE);
    gameEngine.closeParty(party);
    expect((await handshake(token))?.data?.code).toBe(GUEST_PASS_ENDED_CODE);
  });
});

describe('room settings over the socket', () => {
  it('the host changes them in setup: everyone gets the new state, the others a notice; they lock on start', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const notices: { roomCode: string; message: string }[] = [];
    const hostNotices: unknown[] = [];
    p2.socket.on('party:notice', (n: { roomCode: string; message: string }) => notices.push(n));
    host.socket.on('party:notice', (n: unknown) => hostNotices.push(n));
    const roomCode = await partyOf(host, p2);
    expect((p2.latest() as unknown as { settings: unknown }).settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });

    expect(await p2.emit('party:settings', { roomCode, turnSeconds: 15 })).toEqual({ ok: false, error: SETTINGS_HOST_ONLY_ERROR });
    expect(await host.emit('party:settings', { roomCode, turnSeconds: 45 })).toEqual({ ok: false, error: TURN_SECONDS_ERROR });
    expect(await host.emit('party:settings', { roomCode, botSpeed: 'warp' })).toEqual({ ok: false, error: BOT_SPEED_ERROR });
    expect(await host.emit('party:settings', { roomCode, turnSeconds: 15, botSpeed: 'fast' })).toEqual({ ok: true });
    const settingsOf = (c: TestClient) => (c.latest() as unknown as { settings: { turnSeconds: number; botSpeed: string } }).settings;
    await waitUntil(() => settingsOf(p2).turnSeconds === 15, 'p2 sees the new turn limit');
    expect(settingsOf(p2)).toEqual({ turnSeconds: 15, botSpeed: 'fast', hints: 'off' });
    expect(settingsOf(host)).toEqual({ turnSeconds: 15, botSpeed: 'fast', hints: 'off' });
    await waitUntil(() => notices.length === 1, 'p2 hears the change');
    // No bot seated: the bot speed is saved but only the turn limit is announced.
    expect(notices[0]).toEqual({ roomCode, message: `${host.userId.toUpperCase()} set the turn limit to 15 seconds.` });
    expect(hostNotices).toEqual([]);

    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER]]));
    const state = host.latest()!;
    expect(state.turnEndsAt! - state.serverNow).toBeGreaterThan(0);
    expect(await host.emit('party:settings', { roomCode, turnSeconds: 60 })).toEqual({ ok: false, error: SETTINGS_SETUP_ONLY_ERROR });
  });
});

describe('series over the socket', () => {
  type SeriesView = { bestOf: number; target: number; games: number; championUserIds: string[]; scores: { userId: string; points: number; left: boolean }[] } | null;
  const seriesOf = (c: TestClient) => (c.latest() as unknown as { series: SeriesView }).series;

  async function playOut(roomCode: string, all: TestClient[]): Promise<void> {
    const byId = new Map(all.map((c) => [c.userId, c]));
    for (let n = 1; all[0].latest()!.status === 'in_progress'; n++) {
      expect((await byId.get(all[0].latest()!.currentTurnUserId!)!.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => all.every((c) => c.latest()!.calledNumbers.length === n), `everyone sees call ${n}`);
    }
  }

  it('the host sets best of 3; the score and the crown reach everyone, and the setting locks mid-series', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const all = [host, p2];
    const roomCode = await partyOf(host, p2);
    expect(seriesOf(p2)).toBeNull();

    expect(await p2.emit('party:settings', { roomCode, series: 'bo3' })).toEqual({ ok: false, error: SETTINGS_HOST_ONLY_ERROR });
    expect(await host.emit('party:settings', { roomCode, series: 'bo7' })).toEqual({ ok: false, error: SERIES_SETTING_ERROR });
    expect(await host.emit('party:settings', { roomCode, series: 'bo3' })).toEqual({ ok: true });
    await waitUntil(() => seriesOf(p2)?.bestOf === 3, 'p2 sees the series');
    expect(seriesOf(p2)).toMatchObject({ target: 2, games: 0, championUserIds: [] });

    await readyAndStart(roomCode, host, new Map([[host, LOSER], [p2, IDENTITY]]));
    await playOut(roomCode, all);
    await waitUntil(() => seriesOf(host)?.games === 1, 'game 1 counted');
    expect(seriesOf(host)!.scores.map((s) => [s.userId, s.points])).toEqual([[p2.userId, 1], [host.userId, 0]]);

    expect((await host.emit('game:restart', { roomCode })).ok).toBe(true);
    await waitUntil(() => all.every((c) => c.latest()?.status === 'setup'), 'back in setup');
    expect(await host.emit('party:settings', { roomCode, series: 'off' })).toEqual({ ok: false, error: SERIES_LOCKED_ERROR });

    await readyAndStart(roomCode, host, new Map([[host, LOSER], [p2, IDENTITY]]));
    await playOut(roomCode, all);
    await waitUntil(() => seriesOf(host)?.championUserIds.length === 1, 'series won');
    for (const c of all) expect(seriesOf(c)!.championUserIds).toEqual([p2.userId]);
    // Won: the host may now change it again.
    expect((await host.emit('game:restart', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.status === 'setup', 'back in setup');
    expect(await host.emit('party:settings', { roomCode, series: 'bo5' })).toEqual({ ok: true });
    await waitUntil(() => seriesOf(p2)?.bestOf === 5, 'p2 sees the new series');
    expect(seriesOf(p2)!.championUserIds).toEqual([]);
  });
});

describe('teams over the socket', () => {
  type TeamsView = {
    teams: boolean;
    players: { userId: string; team: string | null }[];
    yourTeammates?: { userId: string; layout: (number | null)[] }[];
    winnerUserIds: string[];
    finisherUserIds: string[];
  };
  const view = (c: TestClient) => c.latest() as unknown as TeamsView;

  it('the host turns teams on and moves a seat; teammates get each other\'s boards, opponents never do, and the team wins together', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('q'));
    const p4 = await connect(newUserId('r'));
    const all = [host, p2, p3, p4];
    const roomCode = await partyOf(host, p2, p3, p4);

    expect(await p2.emit('party:settings', { roomCode, teams: 'on' })).toEqual({ ok: false, error: SETTINGS_HOST_ONLY_ERROR });
    expect(await host.emit('party:settings', { roomCode, teams: 'on' })).toEqual({ ok: true });
    await waitUntil(() => all.every((c) => view(c).teams), 'everyone sees teams');
    // Join order: host red, p2 blue, p3 red, p4 blue. Move p3 to blue and p2 to red: host + p2 v p3 + p4.
    expect(await host.emit('party:settings', { roomCode, teamMove: { userId: p3.userId, team: 'blue' } })).toEqual({ ok: true });
    expect(await host.emit('party:settings', { roomCode, teamMove: { userId: p2.userId, team: 'red' } })).toEqual({ ok: true });
    await waitUntil(() => view(p4).players.find((p) => p.userId === p2.userId)?.team === 'red', 'p4 sees the moves');

    // Two more losing boards, told apart from LOSER: its cells reversed, and its rows in reverse order.
    const rowsReversed = [4, 3, 2, 1, 0].flatMap((r) => LOSER.slice(r * 5, r * 5 + 5));
    const boards = new Map([[host, LOSER], [p2, IDENTITY], [p3, [...LOSER].reverse()], [p4, rowsReversed]]);
    await readyAndStart(roomCode, host, boards);
    await waitUntil(() => all.every((c) => !!view(c).yourTeammates), 'teammate boards arrive');
    expect(view(host).yourTeammates).toEqual([{ userId: p2.userId, layout: IDENTITY }]);
    expect(view(p3).yourTeammates).toEqual([{ userId: p4.userId, layout: rowsReversed }]);
    for (const c of all) {
      const text = JSON.stringify(c.latest());
      for (const [other, layout] of boards) {
        if (other === c) continue;
        const mates = view(c).players.find((p) => p.userId === c.userId)!.team === view(c).players.find((p) => p.userId === other.userId)!.team;
        if (!mates) expect(text).not.toContain(JSON.stringify(layout));
      }
    }

    const byId = new Map(all.map((c) => [c.userId, c]));
    for (let n = 1; host.latest()!.status === 'in_progress'; n++) {
      expect((await byId.get(host.latest()!.currentTurnUserId!)!.emit('game:call', { roomCode, number: n })).ok).toBe(true);
      await waitUntil(() => all.every((c) => c.latest()!.calledNumbers.length === n || c.latest()!.status === 'finished'), `everyone sees call ${n}`);
    }
    await waitUntil(() => all.every((c) => c.latest()!.status === 'finished'), 'game over for everyone');
    // p2's board finishes first (1..21 in order); the host shares the team win.
    expect(new Set(view(p4).winnerUserIds)).toEqual(new Set([host.userId, p2.userId]));
    expect(view(p4).finisherUserIds).toEqual([p2.userId]);
  });
});
