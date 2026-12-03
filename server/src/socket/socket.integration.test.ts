import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import jwt from 'jsonwebtoken';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { BingoServer, SOCKET_IO_PATH, startServer } from '../app';
import { resolveJwtSecret } from '../auth/auth.service';
import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';

/**
 * Boots the real HTTP + Socket.IO server in-process on an ephemeral port and
 * drives it with real socket.io clients. Timeouts are shortened so presence
 * and grace behaviour can be observed in well under a second.
 */
const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 200, turnTimeoutMs: 60_000 };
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
  players: { userId: string; connected: boolean; quit: boolean; linesCompleted: number }[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  winnerUserIds: string[];
  yourLayout: (number | null)[];
};

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  events: string[];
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
  return `${name}${userSeq}`;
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
async function connect(userId: string, { ping = true } = {}): Promise<TestClient> {
  const socket = connectClient(url, {
    path: SOCKET_IO_PATH,
    auth: { token: tokenFor(userId) },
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
  for (const event of ['session:ready', 'session:conflict', 'party:closed', 'party:kicked', 'party:resume']) {
    socket.on(event, () => client.events.push(event));
  }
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
  server = await startServer(0, { presenceWatchdogIntervalMs: 25 });
  url = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(TEST_TIMING);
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

  it('a player who stops pinging is marked away and then quit', async () => {
    const host = await connect(newUserId('host'));
    const p2 = await connect(newUserId('p'));
    const p3 = await connect(newUserId('p'));
    const roomCode = await partyOf(host, p2, p3);
    await readyAndStart(roomCode, host, new Map([[host, IDENTITY], [p2, LOSER], [p3, LOSER]]));

    p3.stopPinging();
    await waitUntil(() => host.latest()!.players.find((p) => p.userId === p3.userId)!.quit, 'p3 quit after grace', 1_500);
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.quit).toBe(false);
  });
});
