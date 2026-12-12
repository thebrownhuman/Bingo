import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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
import { configureRateLimits } from './rateLimiter';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';

/**
 * Restart-proof parties, end to end: a real server with room snapshots on a
 * temp dir, real socket.io clients that reconnect on their own (like the
 * app), a graceful close, and a second server on the same port and dir.
 */
const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 400, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, restoreGraceMs: 5_000 };
const PING_INTERVAL_MS = 50;
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const LOSER = (() => {
  const layout: number[] = [];
  const high = new Map([[0, 22], [6, 23], [12, 24], [18, 25]]);
  let next = 1;
  for (let i = 0; i < 25; i++) layout.push(high.get(i) ?? next++);
  return layout;
})();

type Ack = { ok: boolean; error?: string; roomCode?: string; present?: boolean };
type State = {
  roomCode: string;
  adminUserId: string;
  status: string;
  players: { userId: string; connected: boolean; away: boolean; ready: boolean; guest: boolean }[];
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
  server = await startServer(port, { roomsDir: dir, roomFlushIntervalMs: 50, presenceWatchdogIntervalMs: 25 });
  port = server.port;
}

async function shutdown(): Promise<void> {
  await server?.close();
  server = null;
}

/** A client that reconnects by itself and keeps pinging from any screen, like the app. */
async function connect(name: string, guestOf?: string): Promise<TestClient> {
  seq += 1;
  let userId = `${name}_${seq}`;
  let token = jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret);
  if (guestOf) {
    // A guest pass for that room, as POST /api/guest/join mints it.
    const party = partyStore.get(guestOf)!;
    userId = newGuestId();
    token = guestTokens.issue({ guestId: userId, displayName: `Guest ${seq}`, roomCode: party.roomCode, roomCreatedAt: party.createdAt }).token;
  }
  const socket = connectClient(`http://127.0.0.1:${port}`, {
    path: SOCKET_IO_PATH,
    auth: { token, deviceId: `device-${userId}` },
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
  clients.push(client);
  await waitUntil(() => client.readyCount > 0, `${userId} connected`);
  return client;
}

async function partyOf(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', {});
  expect(created.ok).toBe(true);
  for (const other of others) expect((await other.emit('party:join', { roomCode: created.roomCode })).ok).toBe(true);
  const everyone = [host, ...others];
  await waitUntil(() => everyone.every((c) => c.latest()?.players.length === everyone.length), 'everyone sees all players');
  return created.roomCode!;
}

async function callInTurn(roomCode: string, all: TestClient[], n: number): Promise<void> {
  const byId = new Map(all.map((c) => [c.userId, c]));
  const turn = all[0].latest()!.currentTurnUserId!;
  expect(await byId.get(turn)!.emit('game:call', { roomCode, number: n })).toEqual({ ok: true });
  await waitUntil(() => all.every((c) => c.latest()!.calledNumbers.includes(n)), `everyone sees call ${n}`);
}

beforeAll(() => {
  configureTiming(TEST_TIMING);
  configureRateLimits({ eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 });
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await shutdown();
  rmSync(dir, { recursive: true, force: true });
  port = 0;
});

afterAll(() => configureTiming(DEFAULT_TIMING));

describe('restart-proof parties', () => {
  it('a game in progress survives a restart: same boards, calls, turn and host, and plays on to a win', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    await boot();
    const host = await connect('host');
    const p2 = await connect('p');
    const p3 = await connect('p');
    const all = [host, p2, p3];
    const roomCode = await partyOf(host, p2, p3);
    const layouts = new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]);
    for (const [client, layout] of layouts) {
      expect((await client.emit('board:set', { roomCode, layout })).ok).toBe(true);
      expect((await client.emit('board:ready', { roomCode })).ok).toBe(true);
    }
    expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
    await waitUntil(() => all.every((c) => c.latest()?.status === 'in_progress'), 'game started');
    for (const n of [1, 2, 3, 4]) await callInTurn(roomCode, all, n);
    const before = host.latest()!;

    await shutdown();
    // The final snapshot is on disk, and nothing is left in memory.
    expect(readdirSync(dir)).toEqual([`${roomCode}.json`]);
    expect(partyStore.all()).toHaveLength(0);
    await waitUntil(() => all.every((c) => !c.socket.connected), 'clients notice the server is gone');

    // A corrupt file next to it must not stop the boot.
    writeFileSync(path.join(dir, 'ABCD.json'), '{ broken');
    const statesBefore = all.map((c) => c.states.length);
    await boot();
    expect(existsSync(path.join(dir, 'ABCD.json.bad'))).toBe(true);
    expect(partyStore.all().map((p) => p.roomCode)).toEqual([roomCode]);

    // Everyone reconnects on their own and gets the room back, without rejoining by hand.
    await waitUntil(
      () => all.every((c, i) => c.states.length > statesBefore[i] && c.latest()!.players.every((p) => p.connected)),
      'everyone back in the room and connected'
    );
    for (const [client, layout] of layouts) {
      const state = client.latest()!;
      expect(state.roomCode).toBe(roomCode);
      expect(state.status).toBe('in_progress');
      expect(state.adminUserId).toBe(before.adminUserId);
      expect(state.calledNumbers).toEqual([1, 2, 3, 4]);
      expect(state.calls).toEqual(before.calls);
      expect(state.currentTurnUserId).toBe(before.currentTurnUserId);
      expect(state.yourLayout).toEqual(layout);
      expect(state.players.every((p) => !p.away)).toBe(true);
      // The turn countdown restarted: a full window from the reconnect.
      expect(state.turnEndsAt).not.toBeNull();
    }
    expect(await p2.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: true });

    // The game carries on to the same win it was heading for.
    for (let n = 5; host.latest()!.status === 'in_progress'; n++) await callInTurn(roomCode, all, n);
    for (const c of all) {
      expect(c.latest()!.status).toBe('finished');
      expect(c.latest()!.winnerUserIds).toEqual([host.userId]);
      expect(c.latest()!.calledNumbers).toHaveLength(21);
    }
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith(host.userId, expect.objectContaining({ roomCode, won: true }));
  });

  it('a guest gets back into a game after a restart with the same pass, stays a guest and is not recorded', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    await boot();
    const host = await connect('host');
    const created = await host.emit('party:create', {});
    const roomCode = created.roomCode!;
    const guest = await connect('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    const all = [host, guest];
    await waitUntil(() => all.every((c) => c.latest()?.players.length === 2), 'both seated');
    for (const [client, layout] of [[host, LOSER], [guest, IDENTITY]] as const) {
      expect((await client.emit('board:set', { roomCode, layout })).ok).toBe(true);
      expect((await client.emit('board:ready', { roomCode })).ok).toBe(true);
    }
    expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
    await waitUntil(() => all.every((c) => c.latest()?.status === 'in_progress'), 'game started');
    for (const n of [1, 2, 3]) await callInTurn(roomCode, all, n);

    await shutdown();
    await waitUntil(() => all.every((c) => !c.socket.connected), 'clients notice the server is gone');
    const statesBefore = all.map((c) => c.states.length);
    await boot();

    await waitUntil(
      () => all.every((c, i) => c.states.length > statesBefore[i] && c.latest()!.players.every((p) => p.connected)),
      'host and guest back in the room'
    );
    const seat = host.latest()!.players.find((p) => p.userId === guest.userId)!;
    expect(seat.guest).toBe(true);
    expect(host.latest()!.adminUserId).toBe(host.userId);
    expect(guest.latest()!.yourLayout).toEqual(IDENTITY);
    expect(await guest.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: true });

    for (let n = 4; host.latest()!.status === 'in_progress'; n++) await callInTurn(roomCode, all, n);
    expect(host.latest()!.winnerUserIds).toEqual([guest.userId]);
    const recorded = vi.mocked(userStore.recordGame).mock.calls.map(([id]) => id);
    expect(recorded).not.toContain(guest.userId);
  });

  it('a rooms folder that cannot be read does not stop the server: it starts with no rooms and games still work', async () => {
    // BINGO_ROOMS_DIR pointing at a regular file: mkdir and readdir both fail.
    const base = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    dir = path.join(base, 'rooms');
    writeFileSync(dir, 'not a folder');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await boot();
      expect(errors).toHaveBeenCalledWith('[rooms] could not read saved rooms, starting with none:', expect.anything());
      expect(partyStore.all()).toHaveLength(0);

      const host = await connect('host');
      const guest = await connect('p');
      const all = [host, guest];
      const roomCode = await partyOf(host, guest);
      for (const [client, layout] of [[host, IDENTITY], [guest, LOSER]] as const) {
        expect((await client.emit('board:set', { roomCode, layout })).ok).toBe(true);
        expect((await client.emit('board:ready', { roomCode })).ok).toBe(true);
      }
      expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
      await waitUntil(() => all.every((c) => c.latest()?.status === 'in_progress'), 'game started');
      for (let n = 1; host.latest()!.status === 'in_progress'; n++) await callInTurn(roomCode, all, n);
      expect(guest.latest()!.winnerUserIds).toEqual([host.userId]);
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
      await shutdown();
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('a lobby survives a restart with seats, boards and ready flags', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    await boot();
    const host = await connect('host');
    const guest = await connect('p');
    const roomCode = await partyOf(host, guest);
    expect((await guest.emit('board:set', { roomCode, layout: LOSER })).ok).toBe(true);
    expect((await guest.emit('board:ready', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()!.players.some((p) => p.userId === guest.userId && p.ready), 'host sees guest ready');

    await shutdown();
    const readyBefore = guest.readyCount;
    await boot();
    await waitUntil(() => guest.readyCount > readyBefore && guest.latest()!.players.every((p) => p.connected), 'lobby back');
    const state = guest.latest()!;
    expect(state.status).toBe('setup');
    expect(state.adminUserId).toBe(host.userId);
    expect(state.yourLayout).toEqual(LOSER);
    expect(state.players.find((p) => p.userId === guest.userId)!.ready).toBe(true);
  });

  it('a room that did not come back answers party:rejoin with present: false', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    await boot();
    const host = await connect('host');
    const roomCode = await partyOf(host);

    await shutdown();
    // As if the snapshot had expired or been unreadable.
    rmSync(path.join(dir, `${roomCode}.json`));
    const readyBefore = host.readyCount;
    await boot();
    await waitUntil(() => host.readyCount > readyBefore, 'host reconnected');
    expect(await host.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: false });
    expect(await host.emit('party:rejoin', { roomCode: 12 })).toEqual({ ok: true, present: false });
    expect(partyStore.all()).toHaveLength(0);
  });

  it('a player kicked mid-game is not let back in by party:rejoin', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    await boot();
    const host = await connect('host');
    const stays = await connect('p');
    const kicked = await connect('p');
    const all = [host, stays, kicked];
    const roomCode = await partyOf(host, stays, kicked);
    for (const [client, layout] of [[host, IDENTITY], [stays, LOSER], [kicked, LOSER]] as const) {
      expect((await client.emit('board:set', { roomCode, layout })).ok).toBe(true);
      expect((await client.emit('board:ready', { roomCode })).ok).toBe(true);
    }
    expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
    await waitUntil(() => all.every((c) => c.latest()?.status === 'in_progress'), 'game started');

    expect((await host.emit('party:kick', { roomCode, targetUserId: kicked.userId })).ok).toBe(true);
    // As if the kicked player had been offline and missed party:removed: the
    // reconnect check must not put them back in the room.
    expect(await kicked.emit('party:rejoin', { roomCode })).toEqual({ ok: true, present: false });

    const seen = kicked.states.length;
    await callInTurn(roomCode, [host, stays], 1);
    await sleep(100);
    expect(kicked.states.length).toBe(seen);
    expect(host.latest()!.status).toBe('in_progress');
  });

  it('players who never come back after a restart go away once the reconnect grace ends, and their turns are auto-called', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-restart-'));
    configureTiming({ restoreGraceMs: 300 });
    try {
      await boot();
      const host = await connect('host');
      const p2 = await connect('p');
      const roomCode = await partyOf(host, p2);
      for (const c of [host, p2]) {
        expect((await c.emit('board:set', { roomCode, layout: c === host ? IDENTITY : LOSER })).ok).toBe(true);
        expect((await c.emit('board:ready', { roomCode })).ok).toBe(true);
      }
      expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
      await waitUntil(() => host.latest()?.status === 'in_progress', 'game started');

      await shutdown();
      p2.close(); // p2 never returns
      const readyBefore = host.readyCount;
      await boot();
      await waitUntil(() => host.readyCount > readyBefore, 'host reconnected');
      // Inside the grace p2 is offline but not away.
      await waitUntil(() => host.latest()!.players.some((p) => p.userId === p2.userId && !p.connected), 'p2 shown offline');
      expect(host.latest()!.players.find((p) => p.userId === p2.userId)!.away).toBe(false);
      await waitUntil(() => host.latest()!.players.some((p) => p.userId === p2.userId && p.away), 'p2 away after the grace', 2_000);
      if (host.latest()!.currentTurnUserId === host.userId) {
        await host.emit('game:call', { roomCode, number: 1 });
      }
      await waitUntil(() => host.latest()!.calls.some((c) => c.byUserId === p2.userId && c.auto), 'p2 turn auto-called');
    } finally {
      configureTiming(TEST_TIMING);
    }
  });
});
