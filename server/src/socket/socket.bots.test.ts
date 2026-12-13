import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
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
import { userStore } from '../db/userStore';
import { DEFAULT_RATE_LIMITS, configureRateLimits } from './rateLimiter';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { dailyStore } from '../daily/daily.store';
import { HINT_OFF_ERROR } from '../hints/hints';

/**
 * Practice bots over real sockets: party:practice, party:addBot, a full game
 * against a bot, and a bot game that survives a restart.
 */
const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 400, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, restoreGraceMs: 5_000 };
const PING_INTERVAL_MS = 50;
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

type Ack = { ok: boolean; error?: string; roomCode?: string; present?: boolean; botUserId?: string };
type State = {
  roomCode: string;
  adminUserId: string;
  status: string;
  hostLeft: boolean;
  players: { userId: string; displayName: string; connected: boolean; away: boolean; ready: boolean; guest: boolean; bot: { level: string } | null; quit: boolean }[];
  practice: boolean;
  currentTurnUserId: string | null;
  calledNumbers: number[];
  calls: { number: number; byUserId: string; auto: boolean }[];
  winnerUserIds: string[];
  yourLayout: (number | null)[];
  turnEndsAt: number | null;
};

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  readyCount: number;
  notices: string[];
  latest(): State | undefined;
  emit(event: string, payload?: unknown): Promise<Ack>;
  close(): void;
}

const secret = resolveJwtSecret(process.env);
const clients: TestClient[] = [];
let dir: string;
let server: (BingoServer & { port: number }) | null = null;
let port = 0;
let seq = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(check: () => boolean, label: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

async function boot(): Promise<void> {
  server = await startServer(port, { roomsDir: dir, roomFlushIntervalMs: 50, presenceWatchdogIntervalMs: 25, bots: { thinkMs: [5, 15], seed: 3, log: () => {} } });
  port = server.port;
}

async function shutdown(): Promise<void> {
  await server?.close();
  server = null;
}

/** A client that reconnects by itself and keeps pinging from any screen, like the app. */
async function connect(name: string, guestOf?: string, guest: { name?: string; deviceId?: string } = {}): Promise<TestClient> {
  seq += 1;
  let userId = `${name}_${seq}`;
  let token = jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret);
  if (guestOf) {
    // A guest pass for that room, as POST /api/guest/join mints it.
    const party = partyStore.get(guestOf)!;
    userId = newGuestId();
    token = guestTokens.issue({ guestId: userId, displayName: guest.name ?? `Guest ${seq}`, roomCode: party.roomCode, roomCreatedAt: party.createdAt }).token;
  }
  const socket = connectClient(`http://127.0.0.1:${port}`, {
    path: SOCKET_IO_PATH,
    auth: { token, deviceId: guest.deviceId ?? `device-${userId}` },
    transports: ['websocket'],
    forceNew: true,
    reconnection: true,
    reconnectionDelay: 50,
    reconnectionDelayMax: 100,
  });
  const ping = setInterval(() => socket.emit('presence:ping', {}), PING_INTERVAL_MS);
  const client: TestClient = {
    userId,
    socket,
    states: [],
    notices: [],
    readyCount: 0,
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close() {
      clearInterval(ping);
      socket.disconnect();
    },
  };
  socket.on('state', (state: State) => client.states.push(state));
  socket.on('session:ready', () => (client.readyCount += 1));
  socket.on('party:notice', (notice: { message: string }) => client.notices.push(notice.message));
  clients.push(client);
  await waitUntil(() => client.readyCount > 0, `${userId} connected`);
  return client;
}


function nextUncalled(state: State): number {
  for (let n = 1; n <= 25; n++) if (!state.calledNumbers.includes(n)) return n;
  throw new Error('nothing left to call');
}

/** The person calls the lowest number left on their turns; the bot plays its own. */
async function playToTheEnd(host: TestClient, roomCode: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (host.latest()!.status === 'in_progress') {
    if (Date.now() > deadline) throw new Error('game did not finish');
    const state = host.latest()!;
    if (state.currentTurnUserId === host.userId) {
      const n = nextUncalled(state);
      const ack = await host.emit('game:call', { roomCode, number: n });
      if (ack.ok) await waitUntil(() => host.latest()!.calledNumbers.includes(n) || host.latest()!.status !== 'in_progress', `call ${n}`);
    } else {
      await sleep(10);
    }
  }
}

async function readyAndStart(host: TestClient, roomCode: string): Promise<void> {
  expect((await host.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
  expect((await host.emit('board:ready', { roomCode })).ok).toBe(true);
  await waitUntil(() => host.latest()!.players.every((p) => p.ready), 'bots ready');
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => host.latest()?.status === 'in_progress', 'game started');
}

beforeAll(() => {
  configureTiming(TEST_TIMING);
  configureRateLimits({ eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 });
});

beforeEach(async () => {
  vi.mocked(userStore.recordGame).mockReset();
  dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-bots-'));
  await boot();
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await shutdown();
  rmSync(dir, { recursive: true, force: true });
  port = 0;
});

afterAll(() => {
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('practice bots over sockets', () => {
  it('party:practice opens a room hosted by the caller with one bot, and a game against it plays to the end with nothing recorded', async () => {
    const host = await connect('host');
    const practice = await host.emit('party:practice', { level: 'easy' });
    expect(practice.ok).toBe(true);
    const roomCode = practice.roomCode!;
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    const state = host.latest()!;
    expect(state).toMatchObject({ roomCode, adminUserId: host.userId, status: 'setup', practice: true });
    const bot = state.players.find((p) => p.userId !== host.userId)!;
    expect(bot.userId.startsWith('bot-')).toBe(true);
    expect(bot).toMatchObject({ bot: { level: 'easy' }, guest: false, connected: true });

    await readyAndStart(host, roomCode);
    await playToTheEnd(host, roomCode);
    const end = host.latest()!;
    expect(end.status).toBe('finished');
    expect(end.calls.some((c) => c.byUserId === bot.userId && !c.auto)).toBe(true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
    expect(server!.bots.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('party:addBot is for the host in setup; a kick removes the bot', async () => {
    const host = await connect('host');
    const other = await connect('p');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    expect((await other.emit('party:join', { roomCode })).ok).toBe(true);

    expect(await other.emit('party:addBot', { roomCode, level: 'easy' })).toEqual({ ok: false, error: 'Only the host can add bots.' });
    expect(await host.emit('party:addBot', { roomCode, level: 'impossible' })).toEqual({ ok: false, error: 'Pick a bot level: easy, normal, hard or lethal.' });
    const added = await host.emit('party:addBot', { roomCode, level: 'hard' });
    expect(added.ok).toBe(true);
    await waitUntil(() => other.latest()?.players.some((p) => p.userId === added.botUserId && p.bot?.level === 'hard') ?? false, 'everyone sees the bot');
    expect(other.latest()!.practice).toBe(true);
    expect(server!.bots.metrics().active).toBe(1);

    expect((await host.emit('party:kick', { roomCode, targetUserId: added.botUserId })).ok).toBe(true);
    await waitUntil(() => host.latest()!.players.length === 2, 'bot gone');
    expect(host.latest()!.practice).toBe(false);
    expect(server!.bots.metrics().active).toBe(0);
  });

  it('guests can neither add bots nor start practice', async () => {
    const host = await connect('host');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect(await guest.emit('party:addBot', { roomCode, level: 'easy' })).toEqual({ ok: false, error: "Guests can't add bots." });
    const practice = await guest.emit('party:practice', { level: 'easy' });
    expect(practice.ok).toBe(false);
    expect(server!.bots.metrics().active).toBe(0);
  });

  it('a bot game survives a restart: the bot is back in its seat and keeps playing', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:practice', { level: 'normal' })).roomCode!;
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    const botId = host.latest()!.players.find((p) => p.bot)!.userId;
    await readyAndStart(host, roomCode);
    // A few calls each.
    await waitUntil(() => {
      const s = host.latest()!;
      if (s.currentTurnUserId === host.userId) void host.emit('game:call', { roomCode, number: nextUncalled(s) });
      return s.calledNumbers.length >= 4;
    }, 'a few calls');
    await sleep(50);

    await shutdown();
    await waitUntil(() => !host.socket.connected, 'client notices the server is gone');
    const before = host.latest()!.calledNumbers.length;
    const statesBefore = host.states.length;
    await boot();
    await waitUntil(() => host.states.length > statesBefore && host.latest()!.players.every((p) => p.connected), 'back in the room');
    const seat = host.latest()!.players.find((p) => p.userId === botId)!;
    expect(seat.bot).toEqual({ level: 'normal' });
    expect(host.latest()!.adminUserId).toBe(host.userId);
    expect(server!.bots.metrics().active).toBe(1);

    await playToTheEnd(host, roomCode);
    const end = host.latest()!;
    expect(end.status).toBe('finished');
    expect(end.calls.slice(before).some((c) => c.byUserId === botId && !c.auto)).toBe(true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });
});

describe('party follow-ups over sockets', () => {
  it("a kicked guest can't take a seat again from the same browser, even on a fresh pass", async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:create', {})).roomCode!;
    const guest = await connect('guest', roomCode, { name: 'Visitor', deviceId: 'shared-browser' });
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await host.emit('party:kick', { roomCode, targetUserId: guest.userId })).ok).toBe(true);

    const back = await connect('guest', roomCode, { name: 'New Name', deviceId: 'shared-browser' });
    expect(await back.emit('party:join', { roomCode })).toEqual({ ok: false, error: "The host removed you from this room, so you can't join it again." });
    const other = await connect('guest', roomCode, { name: 'Other', deviceId: 'other-browser' });
    expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  });

  it('an account joining under a guest\'s name keeps it; the guest is renamed and told why', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:create', {})).roomCode!;
    const sam = await connect('sam');
    const samName = sam.userId.toUpperCase();
    const guest = await connect('guest', roomCode, { name: samName.toLowerCase() });
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await sam.emit('party:join', { roomCode })).ok).toBe(true);
    await waitUntil(() => guest.notices.length > 0, 'guest told');
    expect(guest.notices[0]).toContain(`"${samName.toLowerCase()} (guest)"`);
    expect(host.notices).toEqual([]);
    await waitUntil(() => host.latest()!.players.length === 3, 'everyone seated');
    const shown = host.latest()!.players.map((p) => p.displayName);
    expect(shown).toContain(samName);
    expect(shown).toContain(`${samName.toLowerCase()} (guest)`);
  });

  it('the only account quitting mid-game leaves the guests playing to the end, with no host', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:create', {})).roomCode!;
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect((await host.emit('party:addBot', { roomCode, level: 'easy' })).ok).toBe(true);
    for (const c of [host, guest]) {
      expect((await c.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
      expect((await c.emit('board:ready', { roomCode })).ok).toBe(true);
    }
    await waitUntil(() => host.latest()!.players.length === 3 && host.latest()!.players.every((p) => p.ready), 'all ready');
    expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
    await waitUntil(() => guest.latest()?.status === 'in_progress', 'started');
    expect((await host.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => guest.latest()!.hostLeft, 'guest sees no host');
    expect(guest.latest()!.adminUserId).toBe('');
    expect((await guest.emit('game:end', { roomCode })).ok).toBe(false);

    await playToTheEnd(guest, roomCode);
    expect(guest.latest()!.status).toBe('finished');
    expect((await guest.emit('game:restart', { roomCode })).ok).toBe(false);
  });

  it('Play again keeps the bots at their levels; leaving frees their pool slots', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:practice', { level: 'hard' })).roomCode!;
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    const botId = host.latest()!.players.find((p) => p.bot)!.userId;
    await readyAndStart(host, roomCode);
    await playToTheEnd(host, roomCode);
    expect(server!.bots.metrics().active).toBe(0);

    expect((await host.emit('game:restart', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()!.status === 'setup', 'back in setup');
    const bot = host.latest()!.players.find((p) => p.userId === botId)!;
    expect(bot.bot).toEqual({ level: 'hard' });
    expect(server!.bots.metrics().active).toBe(1);
    await waitUntil(() => host.latest()!.players.find((p) => p.userId === botId)!.ready, 'bot ready again');

    expect((await host.emit('party:leave', { roomCode })).ok).toBe(true);
    await waitUntil(() => server!.bots.metrics().active === 0, 'pool slot freed');
  });

  it('bots left idle in setup go home with a notice, freeing their slots', async () => {
    configureTiming({ idleSetupBotsMs: 300 });
    try {
      const host = await connect('host');
      const roomCode = (await host.emit('party:practice', { level: 'easy' })).roomCode!;
      await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
      expect(server!.bots.metrics().active).toBe(1);
      await waitUntil(() => host.latest()!.players.length === 1, 'bot sent away');
      expect(host.notices[0]).toMatch(/practice bot left/);
      expect(server!.bots.metrics().active).toBe(0);
      expect(host.latest()!.roomCode).toBe(roomCode);
    } finally {
      configureTiming({ idleSetupBotsMs: DEFAULT_TIMING.idleSetupBotsMs });
    }
  });
});

describe('fair hints over sockets', () => {
  type HintAck = Ack & { number?: number; reason?: string; left?: number | null };
  const hintsUsedOf = (client: TestClient, userId: string) =>
    (client.latest()!.players.find((p) => p.userId === userId) as unknown as { hintsUsed: number }).hintsUsed;

  it('practice starts on 3 per game; a hint comes back to the asker only on their turn, and the bot never asks', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:practice', { level: 'easy' })).roomCode!;
    await waitUntil(() => host.latest()?.players.length === 2, 'bot seated');
    expect((host.latest() as unknown as { settings: { hints: string } }).settings.hints).toBe('three');
    await readyAndStart(host, roomCode);
    await waitUntil(() => host.latest()!.currentTurnUserId === host.userId, 'host turn');
    const hint = (await host.emit('party:hint', { roomCode })) as HintAck;
    expect(hint).toMatchObject({ ok: true, left: 2 });
    expect(host.latest()!.calledNumbers).not.toContain(hint.number);
    expect(hint.reason!.length).toBeGreaterThan(0);
    await waitUntil(() => hintsUsedOf(host, host.userId) === 1, 'count public');
    await host.emit('game:call', { roomCode, number: hint.number });
    await waitUntil(() => host.latest()!.currentTurnUserId !== host.userId || host.latest()!.status !== 'in_progress', 'turn passed');
    if (host.latest()!.status === 'in_progress') {
      expect(((await host.emit('party:hint', { roomCode })) as HintAck).ok).toBe(false);
    }
    await playToTheEnd(host, roomCode);
    const bot = host.latest()!.players.find((p) => p.bot)!;
    expect(hintsUsedOf(host, bot.userId)).toBe(0);
    expect(hintsUsedOf(host, host.userId)).toBe(1);
  });

  it('the other players never hear the hint; a guest can use hints too', async () => {
    const host = await connect('host');
    const roomCode = (await host.emit('party:create', {})).roomCode!;
    const guest = await connect('guest', roomCode, { name: 'Gia' });
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    expect(await host.emit('party:settings', { roomCode, hints: 'unlimited' })).toEqual({ ok: true });
    const heard: { host: unknown[]; guest: unknown[] } = { host: [], guest: [] };
    host.socket.onAny((event, ...args) => heard.host.push([event, args]));
    guest.socket.onAny((event, ...args) => heard.guest.push([event, args]));
    for (const c of [host, guest]) {
      expect((await c.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
      expect((await c.emit('board:ready', { roomCode })).ok).toBe(true);
    }
    expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.status === 'in_progress' && guest.latest()?.status === 'in_progress', 'started');
    for (let turn = 0; turn < 2; turn++) {
      const state = host.latest()!;
      const asker = state.currentTurnUserId === host.userId ? host : guest;
      const other = asker === host ? guest : host;
      expect(((await other.emit('party:hint', { roomCode })) as HintAck).ok).toBe(false);
      const before = heard[other === host ? 'host' : 'guest'].length;
      const hint = (await asker.emit('party:hint', { roomCode })) as HintAck;
      expect(hint).toMatchObject({ ok: true, left: null });
      await waitUntil(() => hintsUsedOf(other, asker.userId) === 1, 'count reaches the other player');
      // Nothing the other player received since names the reason.
      const since = JSON.stringify(heard[other === host ? 'host' : 'guest'].slice(before));
      expect(since).not.toContain(hint.reason!);
      expect(since).not.toContain('"hintCache"');
      const calls = state.calledNumbers.length;
      expect((await asker.emit('game:call', { roomCode, number: hint.number })).ok).toBe(true);
      await waitUntil(() => host.latest()!.calledNumbers.length === calls + 1, 'called');
    }
  });

  it('a daily room has no hints: the setting reads off and party:hint is refused on your own turn', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-daily-hints-'));
    dailyStore.resetForTests(path.join(dir, 'daily.json'));
    try {
      const host = await connect('host');
      const started = await host.emit('party:daily', {});
      expect(started.ok).toBe(true);
      const roomCode = started.roomCode!;
      await waitUntil(() => host.latest()?.players.length === 4, 'daily bots seated');
      expect((host.latest() as unknown as { settings: { hints: string } }).settings.hints).toBe('off');
      expect((await host.emit('party:settings', { roomCode, hints: 'unlimited' })).ok).toBe(false);
      expect((await host.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
      expect((await host.emit('board:ready', { roomCode })).ok).toBe(true);
      await waitUntil(() => host.latest()!.players.every((p) => p.ready), 'bots ready');
      // The room may start itself once everyone is ready; Start is just as good.
      await host.emit('game:start', { roomCode });
      await waitUntil(() => host.latest()?.status === 'in_progress', 'game started');
      await waitUntil(() => host.latest()!.currentTurnUserId === host.userId || host.latest()!.status !== 'in_progress', 'host turn');
      if (host.latest()!.status === 'in_progress') {
        expect(await host.emit('party:hint', { roomCode })).toEqual({ ok: false, error: HINT_OFF_ERROR });
      }
      await playToTheEnd(host, roomCode);
      expect(host.latest()!.players.every((p) => ((p as unknown as { hintsUsed?: number }).hintsUsed ?? 0) === 0)).toBe(true);
    } finally {
      await dailyStore.flush();
      dailyStore.resetForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
