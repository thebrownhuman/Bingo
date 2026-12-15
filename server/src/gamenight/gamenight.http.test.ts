import fs from 'fs';
import os from 'os';
import path from 'path';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InviteReceivedEvent } from '../invite/invite.online';
import type { PushAlert } from '../push/push.service';
import type { User } from '../types';
import type { GameNightEvent, GameNightView } from './gamenight.types';

/**
 * Game nights through the real HTTP and socket server: who may call what,
 * who sees a night, who hears about changes, and what opening the room does.
 * Friendship is stubbed (contacts); accounts, sessions, rooms and the
 * notifier are the real ones. Push is a spy.
 */

type App = typeof import('../app');
type Service = typeof import('./gamenight.service').gameNightService;
type Store = typeof import('./gamenight.store').gameNightStore;

const MINUTE = 60_000;
let playersDir: string;
let dataDir: string;
let app: App;
let service: Service;
let nightStore: Store;
let issueToken: (user: User) => string;
let saveUser: (user: User) => Promise<User>;
let issueGuest: (name: string, roomCode?: string) => { token: string; guestId: string };
let partyOf: (code: string) => { settings: Record<string, unknown>; teams?: boolean; series?: unknown; players: Map<string, unknown> } | undefined;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;
let sockets: ClientSocket[] = [];
const pushed: { userId: string; alert: PushAlert }[] = [];
const withDevice = new Set<string>();

beforeAll(async () => {
  playersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-gn-players-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-gn-data-'));
  process.env.BINGO_PLAYERS_DIR = playersDir;
  process.env.BINGO_GAMENIGHT_FILE = path.join(dataDir, 'gamenights.json');
  const { vi } = await import('vitest');
  vi.resetModules();
  app = await import('../app');
  ({ gameNightService: service } = await import('./gamenight.service'));
  ({ gameNightStore: nightStore } = await import('./gamenight.store'));
  const { userStore } = await import('../db/userStore');
  const { authService } = await import('../auth/auth.service');
  const { guestTokens } = await import('../guest/guest.token');
  const { partyStore } = await import('../party/party.store');
  saveUser = (user) => userStore.upsert(user);
  issueToken = (user) => authService.issueToken(user);
  const { newGuestId } = await import('../guest/guest.identity');
  partyOf = (code) => partyStore.get(code) as never;
  issueGuest = (name, roomCode = 'ZZZZ') => {
    const guestId = newGuestId();
    const created = (roomCode !== 'ZZZZ' ? (partyStore.get(roomCode)?.createdAt as number | undefined) : undefined) ?? Date.now();
    return { token: guestTokens.issue({ guestId, displayName: name, roomCode, roomCreatedAt: created }).token, guestId };
  };
});

beforeEach(async () => {
  pushed.length = 0;
  withDevice.clear();
  nightStore.resetForTests(process.env.BINGO_GAMENIGHT_FILE);
  service.resetForTests({ contacts: () => [...people.values()].map((p) => ({ id: p.user.id, displayName: p.user.displayName })).filter(() => true) });
  server = await app.startServer(0, {
    presenceWatchdogIntervalMs: 50,
    pushSend: (userId, alert) => void pushed.push({ userId, alert }),
    pushHasDevice: (userId) => withDevice.has(userId),
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.disconnect();
  await server.close();
  await nightStore.flush();
  people.clear();
});

afterAll(() => {
  for (const key of ['BINGO_PLAYERS_DIR', 'BINGO_GAMENIGHT_FILE']) delete process.env[key];
  fs.rmSync(playersDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

interface Person {
  user: User;
  token: string;
}
const people = new Map<string, Person>();
let seq = 0;

async function person(name: string): Promise<Person> {
  seq += 1;
  const username = `${name}${seq}`;
  const user = await saveUser({
    id: `id-${username}`,
    username,
    passwordHash: 'x',
    displayName: username.toUpperCase(),
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
  });
  const made = { user, token: issueToken(user) };
  people.set(user.id, made);
  return made;
}

async function call(method: string, url: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON (the calendar file)
  }
  return { status: res.status, json, text, headers: res.headers };
}

interface Live {
  socket: ClientSocket;
  events: GameNightEvent[];
  invites: InviteReceivedEvent[];
  hidden: boolean;
  emit(event: string, payload?: unknown): Promise<any>;
}

async function connect(p: Person): Promise<Live> {
  const socket = connectClient(base, { path: app.SOCKET_IO_PATH, auth: { token: p.token, deviceId: `device-${p.user.id}` }, transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(socket);
  const live: Live = {
    socket,
    events: [],
    invites: [],
    hidden: false,
    emit: (event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve)),
  };
  socket.on('gamenight:changed', (e: GameNightEvent) => live.events.push(e));
  socket.on('invite:received', (e: InviteReceivedEvent) => live.invites.push(e));
  const ping = setInterval(() => socket.emit('presence:ping', { hidden: live.hidden }), 50);
  socket.on('disconnect', () => clearInterval(ping));
  await new Promise<void>((resolve) => socket.on('session:ready', () => resolve()));
  return live;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, label: string, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(10);
  }
}

const schedule = (token: string, invitees: string[], over: Record<string, unknown> = {}) =>
  call('POST', '/api/gamenights', token, { startsAt: Date.now() + 60 * MINUTE, invitees, ...over });

describe('REST: who may call what', () => {
  it('needs an account: no token is 401, a guest pass is 403', async () => {
    expect((await call('GET', '/api/gamenights')).status).toBe(401);
    const guest = issueGuest('Gus').token;
    for (const [method, url] of [
      ['GET', '/api/gamenights'],
      ['GET', '/api/gamenights/contacts'],
      ['POST', '/api/gamenights'],
      ['GET', '/api/gamenights/some-id'],
      ['POST', '/api/gamenights/some-id/rsvp'],
    ] as const) {
      const res = await call(method, url, guest, method === 'POST' ? {} : undefined);
      expect(res.status, `${method} ${url}`).toBe(403);
    }
  });

  it('creates a night, lists it for the host and the invitee, and sends no-store', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const created = await schedule(host.token, [ann.user.id], { title: 'Friday', settings: { boardSize: 6 } });
    expect(created.status).toBe(201);
    expect(created.json.night).toMatchObject({ title: 'Friday', isHost: true, settings: { boardSize: 6 } });
    const hostList = await call('GET', '/api/gamenights', host.token);
    const annList = await call('GET', '/api/gamenights', ann.token);
    expect(hostList.headers.get('cache-control')).toBe('no-store');
    expect(hostList.json.nights.map((n: GameNightView) => n.id)).toEqual([created.json.night.id]);
    expect(annList.json.nights[0]).toMatchObject({ id: created.json.night.id, isHost: false, you: 'pending', canAnswer: true });
    expect(typeof annList.json.serverNow).toBe('number');
  });

  it('answers 400 with the message for a bad request and 404 for strangers (same as a missing night)', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const stranger = await person('eve');
    const bad = await schedule(host.token, [ann.user.id], { startsAt: Date.now() + 5 * MINUTE });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/15 minutes/);
    const night = (await schedule(host.token, [ann.user.id])).json.night as GameNightView;
    const missing = await call('GET', '/api/gamenights/nope', stranger.token);
    for (const [method, suffix, body] of [
      ['GET', '', undefined],
      ['PATCH', '', { title: 'x' }],
      ['POST', '/cancel', {}],
      ['POST', '/rsvp', { answer: 'yes' }],
      ['GET', '/ics', undefined],
    ] as const) {
      const res = await call(method, `/api/gamenights/${night.id}${suffix}`, stranger.token, body);
      expect(res.status, `${method} ${suffix}`).toBe(404);
      expect(res.json).toEqual(missing.json);
    }
    expect(JSON.stringify((await call('GET', '/api/gamenights', stranger.token)).json.nights)).toBe('[]');
  });

  it('RSVPs, shows the answers to the host and the invitees, and refuses a wrong answer', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const bob = await person('bob');
    const night = (await schedule(host.token, [ann.user.id, bob.user.id])).json.night as GameNightView;
    expect((await call('POST', `/api/gamenights/${night.id}/rsvp`, ann.token, { answer: 'maybe' })).json.night.you).toBe('maybe');
    expect((await call('POST', `/api/gamenights/${night.id}/rsvp`, ann.token, { answer: 'sure' })).status).toBe(400);
    expect((await call('POST', `/api/gamenights/${night.id}/rsvp`, host.token, { answer: 'yes' })).status).toBe(400);
    const seenByBob = (await call('GET', `/api/gamenights/${night.id}`, bob.token)).json.night as GameNightView;
    expect(seenByBob.invitees.find((i) => i.userId === ann.user.id)!.rsvp).toBe('maybe');
    expect(seenByBob.counts).toMatchObject({ maybe: 1, pending: 1 });
  });

  it('edits and cancels as the host only', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const night = (await schedule(host.token, [ann.user.id])).json.night as GameNightView;
    expect((await call('PATCH', `/api/gamenights/${night.id}`, ann.token, { title: 'x' })).status).toBe(403);
    expect((await call('PATCH', `/api/gamenights/${night.id}`, host.token, { title: 'Renamed' })).json.night.title).toBe('Renamed');
    expect((await call('POST', `/api/gamenights/${night.id}/cancel`, ann.token, {})).status).toBe(403);
    expect((await call('POST', `/api/gamenights/${night.id}/cancel`, host.token, {})).json.night.status).toBe('cancelled');
  });

  it('serves the calendar file to the host and invitees: UTC start, 15-minute reminder, lobby link', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const startsAt = Date.UTC(2099, 0, 5, 18, 30, 0);
    service.configure({ now: () => startsAt - 20 * 24 * 60 * MINUTE });
    const night = (await schedule(host.token, [ann.user.id], { startsAt, title: 'Quiz, bingo' })).json.night as GameNightView;
    const res = await call('GET', `/api/gamenights/${night.id}/ics`, ann.token);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/calendar/);
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="game-night\.ics"/);
    expect(res.text).toContain('DTSTART:20990105T183000Z');
    expect(res.text).toContain('TRIGGER:-PT15M');
    expect(res.text).toContain('SUMMARY:Bingo: Quiz\\, bingo');
    expect(res.text).toContain(`/bingo/lobby`);
    expect(res.text.endsWith('\r\n')).toBe(true);
  });

  it('answers 429 with Retry-After when too many are scheduled at once', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const { SlidingLimiter } = await import('./gamenight.service');
    service.configure({ createLimiter: new SlidingLimiter(1, 60 * MINUTE) });
    expect((await schedule(host.token, [ann.user.id])).status).toBe(201);
    const res = await schedule(host.token, [ann.user.id]);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('only suggests people the host has played with', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const res = await call('GET', '/api/gamenights/contacts', host.token);
    expect(res.json.contacts.map((c: { id: string }) => c.id).sort()).toEqual([host.user.id, ann.user.id].sort());
    service.configure({ contacts: () => [] });
    const stranger = await schedule(host.token, [ann.user.id]);
    expect(stranger.status).toBe(400);
    expect(stranger.json.error.message).toMatch(/played with/);
  });
});

describe('sockets: notices, the start and opening the room', () => {
  it('tells everyone invited about an edit and a cancel: in app, and by push when they are not looking', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const bob = await person('bob');
    const annLive = await connect(ann);
    const bobLive = await connect(bob);
    withDevice.add(ann.user.id);
    withDevice.add(bob.user.id);
    bobLive.hidden = true;
    await sleep(150);
    const night = (await schedule(host.token, [ann.user.id, bob.user.id])).json.night as GameNightView;
    await until(() => annLive.events.length > 0 && bobLive.events.length > 0, 'invites');
    expect(annLive.events[0]).toMatchObject({ id: night.id, kind: 'invited' });
    // Ann is looking at the app: no push. Bob's page is hidden: push.
    expect(pushed.filter((p) => p.alert.title === 'Game night invite').map((p) => p.userId)).toEqual([bob.user.id]);

    await call('PATCH', `/api/gamenights/${night.id}`, host.token, { title: 'Moved' });
    await until(() => annLive.events.some((e) => e.kind === 'updated'), 'update');
    await call('POST', `/api/gamenights/${night.id}/cancel`, host.token, {});
    await until(() => bobLive.events.some((e) => e.kind === 'cancelled'), 'cancel');
    expect(pushed.filter((p) => p.alert.title === 'Game night changed').map((p) => p.userId)).toEqual([bob.user.id]);
    expect(pushed.filter((p) => p.alert.title === 'Game night cancelled').map((p) => p.userId)).toEqual([bob.user.id]);
  });

  it('pushes to an account that is offline too, and to nobody without a device', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const bob = await person('bob');
    withDevice.add(ann.user.id);
    await schedule(host.token, [ann.user.id, bob.user.id]);
    expect(pushed.map((p) => p.userId)).toEqual([ann.user.id]);
  });

  it('only the host can open, and not before the start', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const hostLive = await connect(host);
    const annLive = await connect(ann);
    const night = (await schedule(host.token, [ann.user.id])).json.night as GameNightView;
    expect(await hostLive.emit('gamenight:open', { id: night.id })).toMatchObject({ ok: false, error: expect.stringMatching(/isn't time yet/) });
    await service.advanceClock(61 * MINUTE);
    expect(await annLive.emit('gamenight:open', { id: night.id })).toEqual({ ok: false, error: 'Only the host can do that.' });
    expect(await hostLive.emit('gamenight:open', { id: 'missing' })).toEqual({ ok: false, error: 'No such game night.' });
    expect(await hostLive.emit('gamenight:open', {})).toMatchObject({ ok: false });
  });

  it('a guest cannot open a game night', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const hostLive = await connect(host);
    const created = await hostLive.emit('party:create', {});
    const night = (await schedule(host.token, [ann.user.id])).json.night as GameNightView;
    await service.advanceClock(61 * MINUTE);
    const guest = issueGuest('Gus', created.roomCode);
    const socket = connectClient(base, {
      path: app.SOCKET_IO_PATH,
      auth: { token: guest.token, deviceId: 'guest-device' },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    await new Promise<void>((resolve) => socket.on('session:ready', () => resolve()));
    const ack = await new Promise<any>((resolve) => socket.emit('gamenight:open', { id: night.id }, resolve));
    expect(ack.ok).toBe(false);
    expect((await call('GET', `/api/gamenights/${night.id}`, host.token)).json.night.status).toBe('scheduled');
  });

  it('at the start the host and Yes/Maybe hear it; opening makes the room with the saved settings and invites Yes and Maybe only', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const bob = await person('bob');
    const cat = await person('cat');
    const dan = await person('dan');
    const hostLive = await connect(host);
    const annLive = await connect(ann);
    const bobLive = await connect(bob);
    const catLive = await connect(cat);
    const danLive = await connect(dan);
    const night = (
      await schedule(host.token, [ann.user.id, bob.user.id, cat.user.id, dan.user.id], {
        title: 'Big one',
        settings: { boardSize: 6, blind: true, teams: true, series: 'bo3', hints: 'three', turnSeconds: 60 },
      })
    ).json.night as GameNightView;
    await call('POST', `/api/gamenights/${night.id}/rsvp`, ann.token, { answer: 'yes' });
    await call('POST', `/api/gamenights/${night.id}/rsvp`, bob.token, { answer: 'no' });
    await call('POST', `/api/gamenights/${night.id}/rsvp`, cat.token, { answer: 'maybe' });

    await service.advanceClock(46 * MINUTE);
    await until(() => annLive.events.some((e) => e.kind === 'reminder'), 'reminder');
    expect(catLive.events.some((e) => e.kind === 'reminder')).toBe(true);
    expect(bobLive.events.some((e) => e.kind === 'reminder')).toBe(false);
    expect(danLive.events.some((e) => e.kind === 'reminder')).toBe(false);
    expect(hostLive.events.some((e) => e.kind === 'reminder')).toBe(false);

    await service.advanceClock(15 * MINUTE);
    await until(() => hostLive.events.some((e) => e.kind === 'start'), 'start for host');
    expect(annLive.events.some((e) => e.kind === 'start')).toBe(true);
    expect(bobLive.events.some((e) => e.kind === 'start')).toBe(false);

    const ack = await hostLive.emit('gamenight:open', { id: night.id });
    expect(ack).toMatchObject({ ok: true, invited: 2 });
    const party = partyOf(ack.roomCode)!;
    expect(party.settings).toMatchObject({ boardSize: 6, blind: true, hints: 'three', turnSeconds: 60 });
    expect(party.series).toMatchObject({ bestOf: 3 });
    expect(party.teams).toBe(true);
    expect([...party.players.keys()]).toEqual([host.user.id]);

    await until(() => annLive.invites.length > 0 && catLive.invites.length > 0, 'room invites');
    expect(annLive.invites[0]).toMatchObject({ roomCode: ack.roomCode, fromName: host.user.displayName });
    expect(catLive.invites[0].roomCode).toBe(ack.roomCode);
    await sleep(150);
    expect(bobLive.invites).toEqual([]);
    expect(danLive.invites).toEqual([]);
    // Everyone's lobby learns the room is open.
    await until(() => [bobLive, danLive].every((l) => l.events.some((e) => e.kind === 'opened')), 'opened refresh');
    expect((await call('GET', `/api/gamenights/${night.id}`, bob.token)).json.night).toMatchObject({ status: 'open', roomCode: ack.roomCode });

    expect(await hostLive.emit('gamenight:open', { id: night.id })).toMatchObject({ ok: false, error: expect.stringMatching(/already open/) });
  });

  it('a Speed night opens a Speed room', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const hostLive = await connect(host);
    const night = (await schedule(host.token, [ann.user.id], { settings: { speed: true, turnSeconds: 60 } })).json.night as GameNightView;
    await service.advanceClock(61 * MINUTE);
    const ack = await hostLive.emit('gamenight:open', { id: night.id });
    expect(ack.ok).toBe(true);
    expect(partyOf(ack.roomCode)!.settings).toMatchObject({ speed: true });
  });

  it('refuses to open while the host is in another live room, and keeps the night openable', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const hostLive = await connect(host);
    const night = (await schedule(host.token, [ann.user.id])).json.night as GameNightView;
    await service.advanceClock(61 * MINUTE);
    const other = await hostLive.emit('party:create', {});
    expect(other.ok).toBe(true);
    const ack = await hostLive.emit('gamenight:open', { id: night.id });
    expect(ack.ok).toBe(false);
    expect((await call('GET', `/api/gamenights/${night.id}`, host.token)).json.night).toMatchObject({ status: 'scheduled', canOpen: true });
  });

  it('a host who never opens: everyone not a No is told it did not start and no room exists', async () => {
    const host = await person('host');
    const ann = await person('ann');
    const bob = await person('bob');
    const hostLive = await connect(host);
    const annLive = await connect(ann);
    const bobLive = await connect(bob);
    const night = (await schedule(host.token, [ann.user.id, bob.user.id])).json.night as GameNightView;
    await call('POST', `/api/gamenights/${night.id}/rsvp`, bob.token, { answer: 'no' });
    await service.advanceClock(60 * MINUTE);
    await service.advanceClock(16 * MINUTE);
    await until(() => annLive.events.some((e) => e.kind === 'missed') && hostLive.events.some((e) => e.kind === 'missed'), 'missed');
    expect(bobLive.events.some((e) => e.kind === 'missed')).toBe(false);
    expect((await call('GET', `/api/gamenights/${night.id}`, ann.token)).json.night).toMatchObject({ status: 'missed', roomCode: null, canOpen: false });
    expect(await hostLive.emit('gamenight:open', { id: night.id })).toMatchObject({ ok: false });
  });
});
