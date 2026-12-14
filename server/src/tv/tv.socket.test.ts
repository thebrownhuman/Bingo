import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: {
    recordGame: vi.fn(),
    // Everyone holds God mode here, so a leak into TV state would show.
    hasGodMode: () => true,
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
import { newGuestId } from '../guest/guest.identity';
import { guestTokens } from '../guest/guest.token';
import { partyStore } from '../party/party.store';
import { DEFAULT_RATE_LIMITS, configureRateLimits, resetJoinBuckets } from '../socket/rateLimiter';
import {
  MAX_TV_SOCKETS_PER_IP,
  MAX_TVS_PER_ROOM,
  TV_CODE_ERROR,
  TV_FULL_ERROR,
  TV_GUEST_ERROR,
  TV_HOST_ONLY_ERROR,
  TV_NAMESPACE,
  TV_BUSY_ERROR,
  TV_RATE_ERROR,
  TvCodeEvent,
  TvScreensEvent,
} from './tv.hub';
import { socketClientIp } from './tv.ip';
import { MAX_CODES_PER_IP, TvPairings } from './tv.pairing';
import { TvState } from './tv.state';

/**
 * TV mode over real sockets: a TV pairs only through its host, follows one
 * room read only, never sees a board or God mode, and stops when the host
 * unpairs or the room closes.
 */
const TEST_TIMING = { disconnectGraceMs: 5_000, heartbeatTimeoutMs: 5_000, turnTimeoutMs: 60_000, awayTurnDelayMs: 50, abandonedGameMs: 60_000, restoreGraceMs: 5_000 };
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const CODE_TTL_MS = 300;

type Ack = { ok: boolean; error?: string; roomCode?: string; screens?: number; [key: string]: unknown };

interface Player {
  userId: string;
  state: Record<string, any> | null;
  screens: TvScreensEvent[];
  readyCount: number;
  emit(event: string, payload?: unknown): Promise<Ack>;
  close(): void;
}

interface Tv {
  socket: ClientSocket;
  codes: TvCodeEvent[];
  states: TvState[];
  reactions: unknown[];
  ended: string[];
  paired: { roomCode: string; resume: string } | null;
  busy: number;
  code(): string;
  close(): void;
}

const secret = resolveJwtSecret(process.env);
const closers: (() => void)[] = [];
let server: (BingoServer & { port: number }) | null = null;
let pairings: TvPairings;
let seq = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(check: () => boolean, label: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

async function player(name: string, guestOf?: string): Promise<Player> {
  seq += 1;
  let userId = `${name}_${seq}`;
  let token = jwt.sign({ userId, username: userId, displayName: userId.toUpperCase(), role: 'player' }, secret);
  if (guestOf) {
    const party = partyStore.get(guestOf)!;
    userId = newGuestId();
    token = guestTokens.issue({ guestId: userId, displayName: `Guest${seq}`, roomCode: party.roomCode, roomCreatedAt: party.createdAt }).token;
  }
  const socket = connectClient(`http://127.0.0.1:${server!.port}`, {
    path: SOCKET_IO_PATH,
    auth: { token, deviceId: `device-${userId}` },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  const p: Player = {
    userId,
    state: null,
    screens: [],
    readyCount: 0,
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, (ack: Ack) => resolve(ack))),
    close: () => socket.disconnect(),
  };
  socket.on('state', (state) => (p.state = state));
  socket.on('tv:screens', (event: TvScreensEvent) => p.screens.push(event));
  socket.on('session:ready', () => (p.readyCount += 1));
  closers.push(p.close);
  await waitUntil(() => p.readyCount > 0, `${userId} connected`);
  return p;
}

/** A TV socket; `ip` arrives as the proxy's X-Forwarded-For entry. */
async function tv(resume?: string, ip?: string): Promise<Tv> {
  const socket = connectClient(`http://127.0.0.1:${server!.port}${TV_NAMESPACE}`, {
    path: SOCKET_IO_PATH,
    auth: resume ? { resume } : {},
    extraHeaders: ip ? { 'x-forwarded-for': `6.6.6.6, ${ip}` } : undefined,
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  const t: Tv = {
    socket,
    codes: [],
    states: [],
    reactions: [],
    ended: [],
    paired: null,
    busy: 0,
    code: () => t.codes[t.codes.length - 1].code,
    close: () => socket.disconnect(),
  };
  socket.on('tv:code', (event: TvCodeEvent) => t.codes.push(event));
  socket.on('tv:state', (state: TvState) => t.states.push(state));
  socket.on('tv:reaction', (event: unknown) => t.reactions.push(event));
  socket.on('tv:ended', (event: { reason: string }) => t.ended.push(event.reason));
  socket.on('tv:paired', (event: { roomCode: string; resume: string }) => (t.paired = event));
  socket.on('tv:busy', () => (t.busy += 1));
  closers.push(t.close);
  await waitUntil(() => t.codes.length > 0 || t.paired !== null || t.busy > 0, 'tv connected');
  return t;
}

async function room(host: Player, others: Player[] = []): Promise<string> {
  const created = await host.emit('party:create', { maxPlayers: 8 });
  expect(created.ok).toBe(true);
  for (const other of others) expect((await other.emit('party:join', { roomCode: created.roomCode })).ok).toBe(true);
  return created.roomCode!;
}

async function startGame(host: Player, roomCode: string, players: Player[]): Promise<void> {
  for (const p of players) {
    expect((await p.emit('board:set', { roomCode, layout: IDENTITY })).ok).toBe(true);
    expect((await p.emit('board:ready', { roomCode })).ok).toBe(true);
  }
  expect((await host.emit('game:start', { roomCode })).ok).toBe(true);
  await waitUntil(() => host.state?.status === 'in_progress', 'game started');
}

async function paired(host: Player, roomCode: string): Promise<Tv> {
  const screen = await tv();
  expect(await host.emit('tv:pair', { roomCode, code: screen.code() })).toEqual({ ok: true, screens: 1 });
  await waitUntil(() => screen.states.length > 0, 'tv got state');
  return screen;
}

const STATE_KEYS = [
  'adminUserId', 'autoStartAt', 'autoStartHeld', 'calledNumbers', 'calls', 'currentTurnUserId', 'finisherUserIds', 'hostLeft', 'maxPlayers',
  'players', 'practice', 'roomCode', 'serverNow', 'settings', 'status', 'teams', 'turnEndsAt', 'winnerUserIds',
];
const PLAYER_KEYS = ['away', 'bot', 'connected', 'displayName', 'guest', 'linesCompleted', 'quit', 'ready', 'team', 'userId'];

beforeAll(() => {
  configureTiming(TEST_TIMING);
  configureRateLimits({ eventBurst: 10_000, eventsPerSec: 10_000, joinBurst: 10_000, joinsPerMin: 10_000, botBurst: 10_000, botsPerMin: 10_000 });
});

beforeEach(async () => {
  resetJoinBuckets();
  pairings = new TvPairings(CODE_TTL_MS);
  server = await startServer(0, {
    presenceWatchdogIntervalMs: 25,
    bots: { thinkMs: [5, 15], seed: 3, log: () => {} },
    tv: { pairings, pairBurst: 3, pairRefillMs: 60_000, codeBurst: 2, codeRefillMs: 60_000 },
  });
});

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await server?.close();
  server = null;
  partyStore.clear();
});

afterAll(() => {
  configureTiming(DEFAULT_TIMING);
  configureRateLimits(DEFAULT_RATE_LIMITS);
});

describe('TV pairing', () => {
  it('shows a TV an unguessable code, and lets only the host pair it', async () => {
    const host = await player('host');
    const ann = await player('ann');
    const roomCode = await room(host, [ann]);
    const guest = await player('guest', roomCode);
    expect((await guest.emit('party:join', { roomCode })).ok).toBe(true);
    const screen = await tv();
    expect(screen.code()).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);

    expect(await ann.emit('tv:pair', { roomCode, code: screen.code() })).toEqual({ ok: false, error: TV_HOST_ONLY_ERROR });
    expect(await guest.emit('tv:pair', { roomCode, code: screen.code() })).toEqual({ ok: false, error: TV_GUEST_ERROR });
    // A refused try doesn't burn the code: the host can still use it.
    expect(await host.emit('tv:pair', { roomCode, code: screen.code().toLowerCase() })).toEqual({ ok: true, screens: 1 });
    await waitUntil(() => screen.states.length > 0, 'tv state');
    expect(screen.paired?.roomCode).toBe(roomCode);
    await waitUntil(() => host.screens.some((s) => s.screens === 1), 'host told one TV is on');
  });

  it('uses a code once, and not after it expires', async () => {
    const host = await player('host');
    const roomCode = await room(host);
    const first = await tv();
    const code = first.code();
    expect((await host.emit('tv:pair', { roomCode, code })).ok).toBe(true);
    expect(await host.emit('tv:pair', { roomCode, code })).toEqual({ ok: false, error: TV_CODE_ERROR });

    const late = await tv();
    await sleep(CODE_TTL_MS + 50);
    expect(await host.emit('tv:pair', { roomCode, code: late.code() })).toEqual({ ok: false, error: TV_CODE_ERROR });
    expect(late.states).toEqual([]);
  });

  it('rate limits pairing per host and fresh codes per TV, and caps TVs per room', async () => {
    const host = await player('host');
    const roomCode = await room(host);
    for (let i = 0; i < 3; i++) expect(await host.emit('tv:pair', { roomCode, code: 'AAAAAAAA' })).toEqual({ ok: false, error: TV_CODE_ERROR });
    expect(await host.emit('tv:pair', { roomCode, code: 'AAAAAAAA' })).toEqual({ ok: false, error: TV_RATE_ERROR });

    const screen = await tv();
    const ask = () => new Promise<Ack>((resolve) => screen.socket.emit('tv:newCode', {}, resolve));
    expect(await ask()).toEqual({ ok: true });
    expect(await ask()).toEqual({ ok: true });
    expect(await ask()).toEqual({ ok: false, error: TV_RATE_ERROR });
    // Only the newest code works.
    expect(new Set(screen.codes.map((c) => c.code)).size).toBe(3);
    expect(pairings.pendingCount()).toBe(1);

  });

  it('refuses a fifth TV in one room', async () => {
    const host = await player('host');
    const roomCode = await room(host);
    // The host may pair only 3 times here, so the first TVs come back on resume tokens instead.
    const party = partyStore.get(roomCode)!;
    const resumes = Array.from({ length: MAX_TVS_PER_ROOM }, () => pairings.issueResume({ roomCode, createdAt: party.createdAt }));
    const bound: Tv[] = [];
    for (const r of resumes) bound.push(await tv(r));
    await waitUntil(() => bound.every((b) => b.paired !== null), 'four TVs paired');
    const fifth = await tv();
    expect(await host.emit('tv:pair', { roomCode, code: fifth.code() })).toEqual({ ok: false, error: TV_FULL_ERROR });
  });
});

describe('a TV is read only', () => {
  it('handles no game action, whatever the TV sends', async () => {
    const host = await player('host');
    const ann = await player('ann');
    const roomCode = await room(host, [ann]);
    await startGame(host, roomCode, [host, ann]);
    const screen = await paired(host, roomCode);
    const before = JSON.stringify({ ...partyStore.get(roomCode)!, players: [...partyStore.get(roomCode)!.players.values()] });

    const events = [
      'game:call', 'game:end', 'game:quit', 'game:restart', 'game:start', 'game:holdAutoStart', 'board:set', 'board:ready',
      'board:unready', 'board:randomize', 'party:create', 'party:join', 'party:leave', 'party:kick', 'party:close',
      'party:transferHost', 'party:settings', 'party:addBot', 'party:react', 'party:godMode', 'party:godSuggest',
      'party:inviteOnline', 'party:practice', 'party:rejoin', 'party:swap', 'presence:ping', 'tv:pair', 'tv:unpair', 'tv:status',
    ];
    const acks: unknown[] = [];
    for (const event of events) {
      screen.socket.emit(event, { roomCode, number: 7, layout: IDENTITY, userId: ann.userId, emoji: 'clap', code: 'AAAAAAAA' }, (ack: unknown) =>
        acks.push([event, ack]),
      );
    }
    await sleep(300);
    expect(acks).toEqual([]);
    const party = partyStore.get(roomCode)!;
    expect(party.calledNumbers).toEqual([]);
    expect(JSON.stringify({ ...party, players: [...party.players.values()] })).toBe(before);
    expect(screen.reactions).toEqual([]);
  });

  it('never gets a board, a layout or God mode data, only whitelisted fields', async () => {
    const host = await player('host');
    const ann = await player('ann');
    const roomCode = await room(host, [ann]);
    const screen = await paired(host, roomCode);
    await startGame(host, roomCode, [host, ann]);
    // The host's own state does carry God mode: the TV's must not.
    expect(host.state).toHaveProperty('yourGodMode');
    expect(host.state).toHaveProperty('yourLayout');

    // Whoever the server picked to go first calls.
    const caller = host.state!.currentTurnUserId === host.userId ? host : ann;
    expect((await caller.emit('game:call', { roomCode, number: 7 })).ok).toBe(true);
    expect((await ann.emit('party:react', { roomCode, emoji: 'fire' })).ok).toBe(true);
    await waitUntil(() => screen.states.some((s) => s.calledNumbers.includes(7)) && screen.reactions.length === 1, 'call and reaction on TV');

    for (const state of screen.states) {
      expect(Object.keys(state).sort()).toEqual(STATE_KEYS);
      for (const p of state.players) expect(Object.keys(p).sort()).toEqual(PLAYER_KEYS);
      const text = JSON.stringify(state);
      expect(text).not.toMatch(/layout|godMode|suggest|board/i);
    }
    expect(screen.reactions[0]).toEqual({ userId: ann.userId, displayName: ann.userId.toUpperCase(), emoji: 'fire', at: expect.any(Number) });
  });
});

describe('ending a TV', () => {
  it('disconnects every TV when the host unpairs, and the old resume token no longer works', async () => {
    const host = await player('host');
    const ann = await player('ann');
    const roomCode = await room(host, [ann]);
    const screen = await paired(host, roomCode);
    const resume = screen.paired!.resume;

    expect(await ann.emit('tv:unpair', { roomCode })).toEqual({ ok: false, error: TV_HOST_ONLY_ERROR });
    expect(await host.emit('tv:unpair', { roomCode })).toEqual({ ok: true, screens: 0 });
    await waitUntil(() => screen.ended.includes('unpaired') && screen.socket.disconnected, 'tv ended');
    await waitUntil(() => host.screens.at(-1)?.screens === 0, 'host told no TV');

    const again = await tv(resume);
    await waitUntil(() => again.ended.includes('expired'), 'stale resume refused');
    expect(again.paired).toBeNull();
    expect(again.codes).toHaveLength(1);
  });

  it('disconnects the TV when the room closes', async () => {
    const host = await player('host');
    const roomCode = await room(host);
    const screen = await paired(host, roomCode);
    expect((await host.emit('party:close', { roomCode })).ok).toBe(true);
    await waitUntil(() => screen.ended.includes('closed') && screen.socket.disconnected, 'tv ended on close');
  });

  it('comes back to its room on its resume token after a dropped connection', async () => {
    const host = await player('host');
    const roomCode = await room(host);
    const screen = await paired(host, roomCode);
    const resume = screen.paired!.resume;
    screen.close();
    const back = await tv(resume);
    await waitUntil(() => back.paired?.roomCode === roomCode && back.states.length > 0, 'resumed');
    expect(back.codes).toEqual([]);
  });

  it('lets anyone seated ask how many TVs show the room', async () => {
    const host = await player('host');
    const ann = await player('ann');
    const stranger = await player('stranger');
    const roomCode = await room(host, [ann]);
    await paired(host, roomCode);
    expect(await ann.emit('tv:status', { roomCode })).toEqual({ ok: true, screens: 1 });
    expect((await stranger.emit('tv:status', { roomCode })).ok).toBe(false);
  });
});

describe('one IP cannot crowd out other TVs', () => {
  // Codes that outlive the test, so none expires while a few dozen sockets open.
  beforeEach(async () => {
    await server?.close();
    pairings = new TvPairings(60_000);
    server = await startServer(0, { tv: { pairings, codeBurst: 2, codeRefillMs: 60_000 } });
  });

  it('reads the IP as Express does behind one proxy: the right-most X-Forwarded-For entry', () => {
    expect(socketClientIp({ address: '10.0.0.2', headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } })).toBe('2.2.2.2');
    expect(socketClientIp({ address: '10.0.0.2', headers: { 'x-forwarded-for': ['1.1.1.1', '3.3.3.3'] } })).toBe('3.3.3.3');
    expect(socketClientIp({ address: '10.0.0.2', headers: {} })).toBe('10.0.0.2');
    expect(socketClientIp({ address: '10.0.0.2', headers: { 'x-forwarded-for': ' , ' } })).toBe('10.0.0.2');
  });

  it('holds at most MAX_CODES_PER_IP waiting codes per IP, freed on drop, pairing and expiry', () => {
    let now = 1_000;
    const codes = new TvPairings(300, () => now, 3);
    expect(MAX_CODES_PER_IP).toBe(10);
    const a = [codes.issue('a1', 'A')!, codes.issue('a2', 'A')!, codes.issue('a3', 'A')!];
    expect(codes.issue('a4', 'A')).toBeNull();
    expect(codes.issue('b1', 'B')).not.toBeNull();
    // A fresh code for the same socket replaces its old one, so it fits.
    a[2] = codes.issue('a3', 'A')!;
    expect(codes.pendingCount('A')).toBe(3);

    codes.dropSocket('a1');
    expect(codes.issue('a4', 'A')).not.toBeNull();
    expect(codes.consume(a[1].code)).toBe('a2');
    expect(codes.pendingCount('A')).toBe(2);
    now += 301;
    expect(codes.issue('a5', 'A')).not.toBeNull(); // the sweep freed the expired ones
    expect(codes.pendingCount('A')).toBe(1);
    expect(codes.pendingCount('B')).toBe(0);
  });

  it('refuses the 11th waiting code from one IP while another IP still gets one; a disconnect frees a slot', async () => {
    const screens: Tv[] = [];
    for (let i = 0; i < MAX_CODES_PER_IP; i++) screens.push(await tv(undefined, '7.7.7.7'));
    expect(screens.every((s) => s.codes.length === 1)).toBe(true);
    expect(pairings.pendingCount('7.7.7.7')).toBe(MAX_CODES_PER_IP);

    const eleventh = await tv(undefined, '7.7.7.7');
    expect(eleventh.busy).toBe(1);
    expect(eleventh.codes).toEqual([]);
    const other = await tv(undefined, '8.8.8.8');
    expect(other.codes).toHaveLength(1);

    screens[0].close();
    await waitUntil(() => pairings.pendingCount('7.7.7.7') === MAX_CODES_PER_IP - 1, 'slot freed');
    const ack = await new Promise<{ ok: boolean }>((resolve) => eleventh.socket.emit('tv:newCode', {}, resolve));
    expect(ack).toEqual({ ok: true });
    expect(eleventh.codes).toHaveLength(1);
  });

  it('refuses more than MAX_TV_SOCKETS_PER_IP open TV sockets from one IP before they connect', async () => {
    const open: Tv[] = [];
    for (let i = 0; i < MAX_TV_SOCKETS_PER_IP; i++) open.push(await tv(undefined, '9.9.9.9'));
    // Past the code cap they connect but wait without a code.
    expect(open.filter((s) => s.busy > 0)).toHaveLength(MAX_TV_SOCKETS_PER_IP - MAX_CODES_PER_IP);
    const pendingBefore = pairings.pendingCount();

    const refused = connectClient(`http://127.0.0.1:${server!.port}${TV_NAMESPACE}`, {
      path: SOCKET_IO_PATH,
      extraHeaders: { 'x-forwarded-for': '9.9.9.9' },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    closers.push(() => refused.disconnect());
    const error = await new Promise<Error>((resolve) => refused.on('connect_error', resolve));
    expect(error.message).toBe(TV_BUSY_ERROR);
    expect(pairings.pendingCount()).toBe(pendingBefore);

    // Another IP is unaffected, and a closed socket frees its place.
    expect((await tv(undefined, '5.5.5.5')).codes).toHaveLength(1);
    open[0].close();
    await sleep(50);
    const again = await tv(undefined, '9.9.9.9');
    expect(again.socket.connected).toBe(true);
    expect(again.codes).toHaveLength(1); // open[0] held a code: its slot is free too
  });
});
