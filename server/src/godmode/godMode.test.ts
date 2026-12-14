import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** Who holds the swap power in this test: the mock store answers from here, read fresh on every event. */
const powers = vi.hoisted(() => new Set<string>());
const recordGame = vi.hoisted(() => vi.fn());

vi.mock('../db/userStore', () => ({
  userStore: {
    recordGame,
    flush: async () => undefined,
    hasGodMode: (id: string) => powers.has(id),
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
import { countCompletedLines } from '../game/board.util';
import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { snapshotBody } from '../party/room.snapshot';
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { DEFAULT_RATE_LIMITS, configureRateLimits, resetJoinBuckets } from '../socket/rateLimiter';
import {
  GOD_MODE_BAD_TOGGLE_ERROR,
  GOD_MODE_DENIED_ERROR,
  GOD_MODE_NO_GAME_ERROR,
  GOD_MODE_OFF_ERROR,
  SWAP_BURST,
  SWAP_CELLS_ERROR,
  SWAP_RATE_ERROR,
  SwapLimiter,
  suggestToggleLimiter,
  swapLimiter,
} from './godMode';
import { setSearchRunner, toSuggestion } from './godSuggest';
import { decisive, searchSuggestion } from './godSearch';
import { notifyGodModeGranted } from './godModeGrants';

const TEST_TIMING = { disconnectGraceMs: 300, heartbeatTimeoutMs: 2_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000 };
const TEST_RATE_LIMITS = { eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000 };
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

/**
 * A mid-game position set straight on the server. On the identity board
 * these calls make rows 1-3 and column 4 (four lines); cell 21 holds 22
 * (called) and cell 24 holds 25 (not called), so swapping cells 21 and 24
 * completes column 5 and the main diagonal: a win. Cells 0 and 1 hold 1 and
 * 2, both called, so swapping them changes nothing visible.
 */
const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
const WIN_SWAP = { a: 21, b: 24 };
/** A board with the uncalled numbers on both diagonals: no line at all with CALLED. */
const NO_LINES = (() => {
  const uncalled = IDENTITY.filter((n) => !CALLED.includes(n));
  const cells = [0, 6, 12, 18, 24, 4];
  const layout: number[] = Array(25).fill(0);
  cells.forEach((cell, i) => (layout[cell] = uncalled[i]));
  const rest = [...CALLED];
  for (let i = 0; i < 25; i++) if (!cells.includes(i)) layout[i] = rest.shift()!;
  return layout;
})();

type Ack = { ok: boolean; error?: string; roomCode?: string; on?: boolean };
type State = Record<string, any> & {
  status: string;
  players: { userId: string; quit: boolean; linesCompleted: number }[];
  yourLayout: (number | null)[];
  winnerUserIds: string[];
  yourGodMode?: { on: boolean };
  yourSwapLog?: { numbers: [number, number]; afterCalls: number }[];
  yourSuggestion?: { best: number | null; avoid: number[] };
};

interface TestClient {
  userId: string;
  socket: ClientSocket;
  states: State[];
  /** Every event this socket received, in order, `state` included. */
  heard: { event: string; payload: unknown }[];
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
    heard: [],
    latest: () => client.states[client.states.length - 1],
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close: () => socket.disconnect(),
  };
  socket.on('session:ready', () => (ready = true));
  socket.on('state', (state: State) => client.states.push(state));
  socket.onAny((event: string, payload: unknown) => client.heard.push({ event, payload }));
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

async function partyOf(host: TestClient, ...others: TestClient[]): Promise<string> {
  const created = await host.emit('party:create', {});
  expect(created.ok).toBe(true);
  const roomCode = created.roomCode!;
  for (const other of others) expect((await other.emit('party:join', { roomCode })).ok).toBe(true);
  const everyone = [host, ...others];
  await waitUntil(() => everyone.every((c) => c.latest()?.players.length === everyone.length), 'everyone seated');
  return roomCode;
}

async function startGame(roomCode: string, host: TestClient, players: TestClient[], layouts: Map<TestClient, number[]> = new Map()): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: layouts.get(p) ?? IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => players.every((c) => c.latest()?.status === 'in_progress'), 'game started');
}

/** Puts the game at the CALLED position, as if those numbers had been called, and tells everyone; `turnOf` then holds the turn. */
async function seedCalls(roomCode: string, players: TestClient[], turnOf?: TestClient): Promise<void> {
  const party = partyStore.get(roomCode)!;
  if (turnOf) party.currentTurnIndex = party.turnOrder.indexOf(turnOf.userId);
  party.calledNumbers = [...CALLED];
  party.calls = CALLED.map((number, i) => ({ number, byUserId: party.turnOrder[i % party.turnOrder.length], auto: false, at: 1_000 + i }));
  for (const p of party.players.values()) p.linesCompleted = countCompletedLines(p.layout, party.calledNumbers);
  const counts = players.map((c) => c.states.length);
  gameEngine.publishStateChange(party);
  await waitUntil(() => players.every((c, i) => c.states.length > counts[i]), 'everyone saw the calls');
}

/** A state with the per-send clock taken out, so two sends of the same room compare equal. */
function stable(state: State | undefined): unknown {
  if (!state) return state;
  const { serverNow: _serverNow, ...rest } = state;
  return JSON.parse(JSON.stringify(rest));
}

/** The search, in-process and with a fixed effort, so a test can work out what the holder must get. */
const TEST_SEARCH = { budgetMs: Infinity, maxRollouts: 300 };

beforeAll(async () => {
  setSearchRunner(async (input) => searchSuggestion(input, TEST_SEARCH));
  configureTiming(TEST_TIMING);
  configureRateLimits(TEST_RATE_LIMITS);
  server = await startServer(0, { presenceWatchdogIntervalMs: 25 });
  url = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  powers.clear();
  recordGame.mockClear();
  swapLimiter.clear();
  suggestToggleLimiter.clear();
  resetJoinBuckets();
  await sleep(20);
});

afterAll(async () => {
  setSearchRunner(null);
  await server.close();
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('SwapLimiter', () => {
  it('allows a burst of 4, then 4 a second, per account', () => {
    let now = 0;
    const limiter = new SwapLimiter(() => now);
    expect(Array.from({ length: SWAP_BURST + 1 }, () => limiter.tryTake('a'))).toEqual([true, true, true, true, false]);
    expect(limiter.tryTake('b')).toBe(true);
    now += 249;
    expect(limiter.tryTake('a')).toBe(false);
    now += 1;
    expect(limiter.tryTake('a')).toBe(true);
    expect(limiter.tryTake('a')).toBe(false);
    now += 10_000;
    expect(Array.from({ length: SWAP_BURST + 1 }, () => limiter.tryTake('a'))).toEqual([true, true, true, true, false]);
  });
});

describe('swap power: who and when', () => {
  it('lets a holder switch it on and swap two of their own numbers; the swap stays and marks follow the numbers', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    powers.add(p2.userId);
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    await seedCalls(roomCode, [host, p2]);

    expect(p2.latest()!.yourGodMode).toEqual({ on: false });
    expect(await p2.emit('party:godMode', { roomCode, on: true })).toEqual({ ok: true, on: true });
    await waitUntil(() => p2.latest()!.yourGodMode?.on === true, 'holder sees it on');

    const lines = p2.latest()!.players.find((p) => p.userId === p2.userId)!.linesCompleted;
    expect(lines).toBe(4);
    expect(await p2.emit('party:swap', { roomCode, a: 0, b: 15 })).toEqual({ ok: true });
    await waitUntil(() => p2.latest()!.yourLayout[0] === 16, 'holder sees the swap');
    expect(p2.latest()!.yourLayout[15]).toBe(1);
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.layout.slice(0, 2)).toEqual([16, 2]);
    // 16 isn't called, so row 1 loses its line: the holder's own count follows at once.
    expect(p2.latest()!.players.find((p) => p.userId === p2.userId)!.linesCompleted).toBe(3);
  });

  it('refuses a player without the power, with nothing that names it', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);

    expect(await p2.emit('party:godMode', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(await p2.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(p2.states.every((s) => !('yourGodMode' in s))).toBe(true);
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.layout).toEqual(IDENTITY);
  });

  it('refuses a guest even if its id were granted', async () => {
    const host = await connect('host');
    const roomCode = await partyOf(host);
    const guest = await connectGuest(roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    powers.add(guest.userId);
    await waitUntil(() => host.latest()?.players.length === 2, 'guest seated');
    await startGame(roomCode, host, [host, guest]);

    expect(guest.latest()!.yourGodMode).toBeUndefined();
    expect(await guest.emit('party:godMode', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(await guest.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
  });

  it('stops working the moment it is revoked, mid-game', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    powers.add(p2.userId);
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    expect((await p2.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    expect((await p2.emit('party:swap', { roomCode, a: 0, b: 1 })).ok).toBe(true);

    powers.delete(p2.userId);
    expect(await p2.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.layout.slice(0, 2)).toEqual([2, 1]);
    // The next state it gets no longer carries the field.
    gameEngine.publishStateChange(partyStore.get(roomCode)!);
    await waitUntil(() => !('yourGodMode' in p2.latest()!), 'field gone');
  });

  it('a grant or revoke mid-game refreshes only that player, and a re-grant starts off', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const p3 = await connect('p');
    const roomCode = await partyOf(host, p2, p3);
    await startGame(roomCode, host, [host, p2, p3]);
    await sleep(50);
    expect('yourGodMode' in p2.latest()!).toBe(false);
    const others = [host, p3];
    const heardBefore = others.map((c) => c.heard.length);

    // Granted (what the admin route does after saving): the menu appears at once, off.
    powers.add(p2.userId);
    notifyGodModeGranted(p2.userId, true);
    await waitUntil(() => p2.latest()?.yourGodMode !== undefined, 'granted state');
    expect(p2.latest()!.yourGodMode).toEqual({ on: false });

    expect((await p2.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    await waitUntil(() => p2.latest()?.yourGodMode?.on === true, 'switched on');

    // Revoked: the field goes and the seat is switched off.
    powers.delete(p2.userId);
    notifyGodModeGranted(p2.userId, false);
    await waitUntil(() => !('yourGodMode' in p2.latest()!), 'revoked state');
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.godModeOn).toBeUndefined();

    // Granted again in the same game: back, but off.
    powers.add(p2.userId);
    notifyGodModeGranted(p2.userId, true);
    await waitUntil(() => p2.latest()?.yourGodMode !== undefined, 're-granted state');
    expect(p2.latest()!.yourGodMode).toEqual({ on: false });

    await sleep(100);
    // Not one event, of any kind, reached anyone else.
    others.forEach((c, i) => expect(c.heard.slice(heardBefore[i])).toEqual([]));
  });

  it('a grant sends nothing to a player who is not in a game in progress', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    await partyOf(host, p2);
    await sleep(50);
    const heard = [host, p2].map((c) => c.heard.length);
    powers.add(p2.userId);
    notifyGodModeGranted(p2.userId, true);
    await sleep(100);
    [host, p2].forEach((c, i) => expect(c.heard.slice(heard[i])).toEqual([]));
  });

  it('needs it switched on for this game, and it starts off in every game', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);

    expect(await host.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_OFF_ERROR });
    expect(await host.emit('party:godMode', { roomCode, on: 'yes' })).toEqual({ ok: false, error: GOD_MODE_BAD_TOGGLE_ERROR });
    expect((await host.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    expect((await host.emit('party:swap', { roomCode, a: 0, b: 1 })).ok).toBe(true);
    expect(await host.emit('party:godMode', { roomCode, on: false })).toEqual({ ok: true, on: false });
    expect(await host.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_OFF_ERROR });

    // On again, then the host ends the game and starts a new one: off again.
    expect((await host.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    expect((await host.emit('game:end', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.status === 'setup', 'back in setup');
    await startGame(roomCode, host, [host, p2]);
    expect(host.latest()!.yourGodMode).toEqual({ on: false });
    expect(await host.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_OFF_ERROR });
  });

  it('refuses outside a game in progress: setup, and after quitting', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const p3 = await connect('p');
    powers.add(p2.userId);
    const roomCode = await partyOf(host, p2, p3);

    expect(await p2.emit('party:godMode', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_NO_GAME_ERROR });
    expect(await p2.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_NO_GAME_ERROR });
    expect(p2.states.every((s) => !('yourGodMode' in s))).toBe(true);

    await startGame(roomCode, host, [host, p2, p3]);
    expect((await p2.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    expect((await p2.emit('game:quit', { roomCode })).ok).toBe(true);
    await waitUntil(() => p2.latest()!.players.find((p) => p.userId === p2.userId)!.quit, 'quit seen');
    expect(await p2.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_NO_GAME_ERROR });
    expect('yourGodMode' in p2.latest()!).toBe(false);
    // A room the holder isn't seated in reads like no power at all.
    expect(await p2.emit('party:swap', { roomCode: 'ZZZZ', a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
  });

  it('refuses bad cell indices', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    expect((await host.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);

    for (const [a, b] of [[3, 3], [-1, 0], [0, 25], [0.5, 1], ['0', 1], [null, 1], [undefined, 2], [0, {}]] as unknown[][]) {
      expect(await host.emit('party:swap', { roomCode, a, b })).toEqual({ ok: false, error: SWAP_CELLS_ERROR });
    }
    expect(partyStore.get(roomCode)!.players.get(host.userId)!.layout).toEqual(IDENTITY);
  });

  it('on a 6x6 board, swaps any of the 36 cells and refuses past them', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    expect((await host.emit('party:settings', { roomCode, boardSize: 6 })).ok).toBe(true);
    const id36 = Array.from({ length: 36 }, (_, i) => i + 1);
    await startGame(roomCode, host, [host, p2], new Map([[host, id36], [p2, id36]]));
    expect((await host.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);

    for (const [a, b] of [[0, 36], [-1, 35], [35, 35]] as unknown[][]) {
      expect(await host.emit('party:swap', { roomCode, a, b })).toEqual({ ok: false, error: SWAP_CELLS_ERROR });
    }
    expect(await host.emit('party:swap', { roomCode, a: 0, b: 35 })).toEqual({ ok: true });
    const layout = partyStore.get(roomCode)!.players.get(host.userId)!.layout;
    expect([layout[0], layout[35]]).toEqual([36, 1]);
  });

  it('rate-limits swaps to about 4 a second', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    expect((await host.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);

    const acks = await Promise.all(Array.from({ length: SWAP_BURST + 1 }, () => host.emit('party:swap', { roomCode, a: 0, b: 1 })));
    expect(acks.filter((a) => a.ok)).toHaveLength(SWAP_BURST);
    expect(acks.filter((a) => !a.ok)).toEqual([{ ok: false, error: SWAP_RATE_ERROR }]);
    await sleep(300);
    expect((await host.emit('party:swap', { roomCode, a: 0, b: 1 })).ok).toBe(true);
  });
});

describe('swap power: secret', () => {
  it('sends the other players nothing at all, and their next state is exactly what it was', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    const p3 = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder, p3);
    const guest = await connectGuest(roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    const others = [host, p3, guest];
    await waitUntil(() => others.every((c) => c.latest()?.players.length === 4), 'everyone seated');
    await startGame(roomCode, host, [host, holder, p3, guest], new Map([[host, NO_LINES], [p3, NO_LINES], [guest, NO_LINES]]));
    await seedCalls(roomCode, [host, holder, p3, guest]);

    const before = others.map((c) => stable(c.latest()));
    const heardBefore = others.map((c) => c.heard.length);
    const holderBefore = holder.latest()!;

    expect((await holder.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    // Swap two called numbers (no line changes), then two more and back.
    expect(await holder.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: true });
    expect((await holder.emit('party:swap', { roomCode, a: 5, b: 6 })).ok).toBe(true);
    expect((await holder.emit('party:swap', { roomCode, a: 5, b: 6 })).ok).toBe(true);
    await waitUntil(() => holder.latest()!.yourLayout[0] === 2, 'holder sees it');
    await sleep(100);

    // Not one event, of any kind, reached anyone else.
    others.forEach((c, i) => expect(c.heard.slice(heardBefore[i])).toEqual([]));

    // The next ordinary broadcast: identical for everyone else, and only yourLayout (and the field) differs for the holder.
    const counts = [...others, holder].map((c) => c.states.length);
    gameEngine.publishStateChange(partyStore.get(roomCode)!);
    await waitUntil(() => [...others, holder].every((c, i) => c.states.length > counts[i]), 'broadcast seen');
    others.forEach((c, i) => expect(stable(c.latest())).toEqual(before[i]));
    const { yourLayout: layoutAfter, yourGodMode: godAfter, yourSwapLog: logAfter, ...holderRest } = stable(holder.latest()) as State;
    const { yourLayout: layoutBefore, yourGodMode: godBefore, yourSwapLog: logBefore, ...holderRestBefore } = stable(holderBefore) as State;
    expect(holderRest).toEqual(holderRestBefore);
    expect(layoutBefore.slice(0, 2)).toEqual([1, 2]);
    expect(layoutAfter.slice(0, 2)).toEqual([2, 1]);
    expect([godBefore, godAfter]).toEqual([{ on: false }, { on: true }]);
    // The holder's own log: the numbers and the call each swap came after.
    expect(logBefore).toBeUndefined();
    expect(logAfter).toEqual([
      { numbers: [1, 2], afterCalls: CALLED.length },
      { numbers: [6, 7], afterCalls: CALLED.length },
      { numbers: [7, 6], afterCalls: CALLED.length },
    ]);

    // Nobody else ever saw the fields, and the room snapshot carries only the swapped layout.
    for (const c of others) expect(c.states.every((s) => !('yourGodMode' in s) && !/"\w*god\w*":|swap/i.test(JSON.stringify(s)))).toBe(true);
    for (const c of others) expect(JSON.stringify(c.heard)).not.toMatch(/swap/i);
    const snapshot = JSON.stringify(snapshotBody(partyStore.get(roomCode)!));
    expect(snapshot).not.toMatch(/"\w*god\w*":|swap/i);
    expect(snapshotBody(partyStore.get(roomCode)!).players.find((p) => p.userId === holder.userId)!.layout.slice(0, 2)).toEqual([2, 1]);
  });

  it('keeps the public line count unchanged until the next call', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder);
    await startGame(roomCode, host, [host, holder], new Map([[host, NO_LINES]]));
    await seedCalls(roomCode, [host, holder]);
    expect((await holder.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    // Moves the uncalled 16 into row 1: the holder drops from 4 lines to 3, privately.
    expect((await holder.emit('party:swap', { roomCode, a: 0, b: 15 })).ok).toBe(true);
    await waitUntil(() => holder.latest()!.yourLayout[0] === 16, 'swap seen');

    const seenBy = (c: TestClient) => c.latest()!.players.find((p) => p.userId === holder.userId)!.linesCompleted;
    expect(seenBy(holder)).toBe(3);
    gameEngine.publishStateChange(partyStore.get(roomCode)!);
    await sleep(50);
    expect(seenBy(host)).toBe(4);
  });
});

describe('swap power: winning', () => {
  it('a swap that completes the win ends nothing; the next call does, for everyone, with stats recorded', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder);
    await startGame(roomCode, host, [host, holder], new Map([[host, NO_LINES]]));
    await seedCalls(roomCode, [host, holder], host);
    expect((await holder.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);

    const hostHeard = host.heard.length;
    const hostBefore = stable(host.latest());
    const count = holder.states.length;
    expect(await holder.emit('party:swap', { roomCode, ...WIN_SWAP })).toEqual({ ok: true });
    await waitUntil(() => holder.states.length > count, 'holder sees the swap');
    await sleep(100);
    // Nothing happened for anyone: no end, no winner, not one event to the host.
    expect(holder.latest()!.status).toBe('in_progress');
    expect(holder.latest()!.winnerUserIds).toEqual([]);
    expect(holder.latest()!.players.find((p) => p.userId === holder.userId)!.linesCompleted).toBe(6);
    expect(host.heard.slice(hostHeard)).toEqual([]);
    expect(recordGame).not.toHaveBeenCalled();
    gameEngine.publishStateChange(partyStore.get(roomCode)!);
    await sleep(50);
    expect(stable(host.latest())).toEqual(hostBefore);
    expect(host.latest()!.players.find((p) => p.userId === holder.userId)!.linesCompleted).toBe(4);

    // The host's next call (one that is no use to the host's own board) ends it.
    expect((await host.emit('game:call', { roomCode, number: 16 })).ok).toBe(true);
    await waitUntil(() => [host, holder].every((c) => c.latest()?.status === 'finished'), 'everyone sees the end');
    for (const c of [host, holder]) expect(c.latest()!.winnerUserIds).toEqual([holder.userId]);
    expect(host.latest()!.players.find((p) => p.userId === holder.userId)!.linesCompleted).toBe(6);
    expect('yourGodMode' in holder.latest()!).toBe(false);
    expect('yourSwapLog' in holder.latest()!).toBe(false);

    expect(recordGame).toHaveBeenCalledTimes(2);
    expect(recordGame).toHaveBeenCalledWith(holder.userId, expect.objectContaining({ roomCode, won: true }));
    expect(recordGame).toHaveBeenCalledWith(host.userId, expect.objectContaining({ roomCode, won: false }));
    expect(await holder.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: false, error: GOD_MODE_NO_GAME_ERROR });
  });
});

describe('suggestions', () => {
  /** What the server would suggest to `userId` right now, worked out straight from the room (nothing off their turn). */
  function expected(roomCode: string, userId: string) {
    const party = partyStore.get(roomCode)!;
    if (party.turnOrder[party.currentTurnIndex] !== userId) return { best: null, avoid: [] };
    const seats = party.turnOrder
      .map((id) => party.players.get(id)!)
      .filter((p) => !p.quit)
      .map((p) => ({ userId: p.userId, layout: p.layout, model: p.bot ? p.bot.level : ('human' as const) }));
    const input = { holderId: userId, seats, calls: party.calls, swaps: party.players.get(userId)!.godModeOn === true };
    return toSuggestion(decisive(input) ?? searchSuggestion(input, TEST_SEARCH));
  }
  /** Waits for the holder's latest state to carry exactly what the server should suggest now. */
  async function suggested(roomCode: string, client: { latest: () => any }, userId: string, label: string) {
    const want = JSON.stringify(expected(roomCode, userId));
    await waitUntil(() => JSON.stringify(client.latest()!.yourSuggestion) === want, label);
  }

  it('starts off; switched on, only the holder gets the suggestion, and nobody else hears a thing', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    const p3 = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder, p3);
    await startGame(roomCode, host, [host, holder, p3], new Map([[host, NO_LINES], [p3, NO_LINES]]));
    await seedCalls(roomCode, [host, holder, p3], holder);
    const others = [host, p3];

    // Off at the start of the game.
    expect(holder.states.every((s) => !('yourSuggestion' in s))).toBe(true);
    const heardBefore = others.map((c) => c.heard.length);

    expect(await holder.emit('party:godSuggest', { roomCode, on: true })).toEqual({ ok: true, on: true });
    await waitUntil(() => holder.latest()!.yourSuggestion !== undefined, 'holder gets a suggestion');
    // The identity board wins with 25 (two lines) or 17 (one): the bigger win,
    // a sure one. Nothing hands anyone else a win, so nothing to avoid.
    const suggestion = holder.latest()!.yourSuggestion!;
    expect(suggestion).toEqual({ best: 25, avoid: [], winPercent: 100 });
    // Independent of the swap switch.
    expect(holder.latest()!.yourGodMode).toEqual({ on: false });
    await sleep(100);
    others.forEach((c, i) => expect(c.heard.slice(heardBefore[i])).toEqual([]));

    // Off again: the field goes.
    expect(await holder.emit('party:godSuggest', { roomCode, on: false })).toEqual({ ok: true, on: false });
    await waitUntil(() => !('yourSuggestion' in holder.latest()!), 'field gone');
    await sleep(50);
    others.forEach((c, i) => expect(c.heard.slice(heardBefore[i])).toEqual([]));
  });

  it('recomputes after every call and every swap, and other players never see a trace of it', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder);
    await startGame(roomCode, host, [host, holder]);
    expect((await holder.emit('party:godSuggest', { roomCode, on: true })).ok).toBe(true);
    await suggested(roomCode, holder, holder.userId, 'suggestion');

    // A few calls, whoever's turn it is: each push to the holder carries a fresh
    // suggestion on their turn, and an empty one (the switch still on) off it.
    const turns = new Set<boolean>();
    for (let i = 0; i < 4; i++) {
      const party = partyStore.get(roomCode)!;
      const holderTurn = party.turnOrder[party.currentTurnIndex] === holder.userId;
      turns.add(holderTurn);
      const caller = holderTurn ? holder : host;
      const suggestion = holder.latest()!.yourSuggestion!;
      if (holderTurn) expect(suggestion.best).not.toBeNull();
      else expect(suggestion).toEqual({ best: null, avoid: [] });
      const number = suggestion.best ?? Array.from({ length: 25 }, (_, k) => k + 1).find((n) => !party.calledNumbers.includes(n))!;
      const count = holder.states.length;
      expect((await caller.emit('game:call', { roomCode, number })).ok).toBe(true);
      await waitUntil(() => holder.states.length > count && holder.latest()!.calledNumbers.length === i + 1, 'call seen');
      await suggested(roomCode, holder, holder.userId, 'fresh suggestion');
      expect(holder.latest()!.calledNumbers).not.toContain(holder.latest()!.yourSuggestion!.best);
    }
    expect([...turns].sort()).toEqual([false, true]);

    // A swap changes the holder's board: the suggestion follows it (on their turn).
    {
      const party = partyStore.get(roomCode)!;
      if (party.turnOrder[party.currentTurnIndex] !== holder.userId) {
        const count = holder.states.length;
        const number = Array.from({ length: 25 }, (_, k) => k + 1).find((n) => !party.calledNumbers.includes(n))!;
        expect((await host.emit('game:call', { roomCode, number })).ok).toBe(true);
        await waitUntil(() => holder.states.length > count, 'turn passed');
      }
    }
    await suggested(roomCode, holder, holder.userId, 'suggestion on the turn');
    expect(holder.latest()!.yourSuggestion!.best).not.toBeNull();
    expect((await holder.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    const uncalled = partyStore.get(roomCode)!.players.get(holder.userId)!.layout.findIndex((n) => !partyStore.get(roomCode)!.calledNumbers.includes(n!));
    const count = holder.states.length;
    expect((await holder.emit('party:swap', { roomCode, a: uncalled, b: (uncalled + 7) % 25 })).ok).toBe(true);
    await waitUntil(() => holder.states.length > count, 'swap seen');
    await suggested(roomCode, holder, holder.userId, 'suggestion after the swap');

    // The other player: never the field, never anything named like it.
    for (const s of host.states) {
      expect('yourSuggestion' in s).toBe(false);
      expect(JSON.stringify(s)).not.toMatch(/suggest|"avoid"|"best"/i);
    }
    expect(host.heard.every((h) => !/suggest|god/i.test(h.event))).toBe(true);
    // Nor the room snapshot.
    expect(JSON.stringify(snapshotBody(partyStore.get(roomCode)!))).not.toMatch(/suggest|"avoid"|"best"|"\w*god\w*":/i);
  });

  it('refuses a player without the power with "Not allowed.", and a guest too', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    const guest = await connectGuest(roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    powers.add(guest.userId);
    await waitUntil(() => host.latest()?.players.length === 3, 'guest seated');
    await startGame(roomCode, host, [host, p2, guest]);

    expect(await p2.emit('party:godSuggest', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(await guest.emit('party:godSuggest', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.godSuggestOn).toBeUndefined();
    await sleep(50);
    for (const c of [host, p2, guest]) expect(c.states.every((s) => !('yourSuggestion' in s))).toBe(true);
  });

  it('refuses outside a game in progress, a bad toggle, and toggling too fast', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    expect(await host.emit('party:godSuggest', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_NO_GAME_ERROR });
    await startGame(roomCode, host, [host, p2]);
    expect(await host.emit('party:godSuggest', { roomCode, on: 1 })).toEqual({ ok: false, error: GOD_MODE_BAD_TOGGLE_ERROR });

    const acks = await Promise.all(Array.from({ length: SWAP_BURST + 1 }, (_, i) => host.emit('party:godSuggest', { roomCode, on: i % 2 === 0 })));
    expect(acks.filter((a) => a.ok)).toHaveLength(SWAP_BURST);
    expect(acks.filter((a) => !a.ok)).toEqual([{ ok: false, error: SWAP_RATE_ERROR }]);
  });

  it('is off in every new game', async () => {
    const host = await connect('host');
    powers.add(host.userId);
    const p2 = await connect('p');
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    expect((await host.emit('party:godSuggest', { roomCode, on: true })).ok).toBe(true);
    await waitUntil(() => host.latest()!.yourSuggestion !== undefined, 'on');
    expect((await host.emit('game:end', { roomCode })).ok).toBe(true);
    await waitUntil(() => host.latest()?.status === 'setup', 'back in setup');
    expect(partyStore.get(roomCode)!.players.get(host.userId)!.godSuggestOn).toBeUndefined();
    await startGame(roomCode, host, [host, p2]);
    expect('yourSuggestion' in host.latest()!).toBe(false);
    expect(host.latest()!.yourGodMode).toEqual({ on: false });
  });

  it('a revoke switches it off, and a re-grant mid-game starts off', async () => {
    const host = await connect('host');
    const p2 = await connect('p');
    powers.add(p2.userId);
    const roomCode = await partyOf(host, p2);
    await startGame(roomCode, host, [host, p2]);
    expect((await p2.emit('party:godSuggest', { roomCode, on: true })).ok).toBe(true);
    await waitUntil(() => p2.latest()!.yourSuggestion !== undefined, 'on');
    const hostHeard = host.heard.length;

    powers.delete(p2.userId);
    notifyGodModeGranted(p2.userId, false);
    await waitUntil(() => !('yourSuggestion' in p2.latest()!), 'revoked');
    expect(partyStore.get(roomCode)!.players.get(p2.userId)!.godSuggestOn).toBeUndefined();
    expect(await p2.emit('party:godSuggest', { roomCode, on: true })).toEqual({ ok: false, error: GOD_MODE_DENIED_ERROR });

    powers.add(p2.userId);
    notifyGodModeGranted(p2.userId, true);
    await waitUntil(() => p2.latest()?.yourGodMode !== undefined, 're-granted');
    expect('yourSuggestion' in p2.latest()!).toBe(false);
    await sleep(50);
    expect(host.heard.slice(hostHeard)).toEqual([]);
  });

  it('goes with the game when it ends: the finished state carries no suggestion', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder);
    await startGame(roomCode, host, [host, holder], new Map([[host, NO_LINES]]));
    await seedCalls(roomCode, [host, holder], holder);
    expect((await holder.emit('party:godSuggest', { roomCode, on: true })).ok).toBe(true);
    await waitUntil(() => holder.latest()!.yourSuggestion?.best === 25, 'suggests the win');
    const party = partyStore.get(roomCode)!;
    const caller = party.turnOrder[party.currentTurnIndex] === host.userId ? host : holder;
    expect((await caller.emit('game:call', { roomCode, number: 25 })).ok).toBe(true);
    await waitUntil(() => holder.latest()!.status === 'finished', 'finished');
    expect(holder.latest()!.winnerUserIds).toEqual([holder.userId]);
    expect('yourSuggestion' in holder.latest()!).toBe(false);
  });
});

describe('"How it ended": your own board history', () => {
  it('reaches only its owner, only once the game is over, as the final board: no swaps in it, and nobody else ever hears of them', async () => {
    const host = await connect('host');
    const holder = await connect('p');
    powers.add(holder.userId);
    const roomCode = await partyOf(host, holder);
    const hostBoard = [...IDENTITY].reverse();
    await startGame(roomCode, host, [host, holder], new Map([[host, hostBoard]]));
    await seedCalls(roomCode, [host, holder], holder);
    expect((await holder.emit('party:godMode', { roomCode, on: true })).ok).toBe(true);
    expect(await holder.emit('party:swap', { roomCode, a: 0, b: 1 })).toEqual({ ok: true });
    expect(await holder.emit('party:swap', { roomCode, ...WIN_SWAP })).toEqual({ ok: true });
    // The win counts on the next call: the holder's own.
    expect((await holder.emit('game:call', { roomCode, number: 16 })).ok).toBe(true);
    await waitUntil(() => [host, holder].every((c) => c.latest()?.status === 'finished'), 'finished');
    expect(holder.latest()!.winnerUserIds).toEqual([holder.userId]);

    // The replay shows the board as it ended from the first frame: no swaps, not even for the holder.
    const final = [...IDENTITY];
    for (const { a, b } of [{ a: 0, b: 1 }, WIN_SWAP]) [final[a], final[b]] = [final[b], final[a]];
    expect(holder.latest()!.yourLayout).toEqual(final);
    expect(holder.latest()!.yourReplay).toEqual({ initialLayout: final });
    expect(JSON.stringify(holder.latest())).not.toMatch(/swap|moves|afterCalls/i);
    expect(host.latest()!.yourReplay).toEqual({ initialLayout: hostBoard });
    // No state before the end carried it, for anyone.
    for (const c of [host, holder]) expect(c.states.filter((s) => s.status !== 'finished').every((s) => !('yourReplay' in s))).toBe(true);
    // Nothing the host heard, ever, holds the holder's swaps or board history.
    const heard = JSON.stringify(host.heard);
    expect(heard).not.toContain('"a":0,"b":1');
    expect(heard).not.toContain(`"a":${WIN_SWAP.a}`);
    expect(heard).not.toContain(JSON.stringify(IDENTITY));
  });
});
