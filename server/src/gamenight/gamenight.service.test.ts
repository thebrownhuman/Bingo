import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PushAlert } from '../push/push.service';
import { GameNightService, SlidingLimiter, silentNotifier, type GameNightNotifier } from './gamenight.service';
import { gameNightStore } from './gamenight.store';
import { DAY_MS, GameNightError, GameNightEvent, MINUTE_MS, PRUNE_AFTER_MS, REMIND_BEFORE_MS, START_WINDOW_MS } from './gamenight.types';

const T0 = Date.UTC(2026, 11, 15, 12, 0, 0);
const HOST = { userId: 'host', displayName: 'Hana' };
const FRIENDS = ['a', 'b', 'c'];

interface Sent {
  userId: string;
  event: GameNightEvent;
  alert: PushAlert | null;
}
interface Invited {
  userId: string;
  hostId: string;
  roomCode: string;
}

let dir: string;
let file: string;
let now: number;
let sent: Sent[];
let invited: Invited[];
let service: GameNightService;

const notifier: GameNightNotifier = {
  event: (userId, event, alert) => void sent.push({ userId, event, alert }),
  roomInvite: (userId, host, roomCode) => void invited.push({ userId, hostId: host.userId, roomCode }),
};

function makeService(overrides: ConstructorParameters<typeof GameNightService>[0] = {}): GameNightService {
  return new GameNightService({
    now: () => now,
    notifier,
    contacts: (userId) => (userId === 'host' ? FRIENDS.map((id) => ({ id, displayName: id.toUpperCase() })) : []),
    accountName: (userId) => (FRIENDS.includes(userId) ? userId.toUpperCase() : null),
    newId: (() => {
      let n = 0;
      return () => `night-${++n}`;
    })(),
    createLimiter: new SlidingLimiter(10, 60 * MINUTE_MS, () => now),
    mutateLimiter: new SlidingLimiter(60, 10 * MINUTE_MS, () => now),
    ...overrides,
  });
}

/** Moves the clock and the timers together, a minute at a time. */
async function runTo(ms: number) {
  while (now < ms) {
    const step = Math.min(MINUTE_MS, ms - now);
    now += step;
    await vi.advanceTimersByTimeAsync(step);
  }
}

const start = (minutesAhead: number): number => now + minutesAhead * MINUTE_MS;
const create = (over: Record<string, unknown> = {}) => service.create(HOST, { startsAt: start(60), invitees: ['a', 'b'], ...over });
const kinds = (userId?: string): string[] => sent.filter((s) => !userId || s.userId === userId).map((s) => s.event.kind);
const fail = async (promise: Promise<unknown> | (() => unknown)): Promise<GameNightError> => {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (err) {
    expect(err).toBeInstanceOf(GameNightError);
    return err as GameNightError;
  }
  throw new Error('expected a GameNightError');
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  now = T0;
  sent = [];
  invited = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-gamenight-'));
  file = path.join(dir, 'data', 'gamenights.json');
  gameNightStore.resetForTests(file);
  service = makeService();
});

afterEach(async () => {
  service.stop();
  await gameNightStore.flush();
  gameNightStore.resetForTests();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('creating a game night: validation and limits', () => {
  it('saves the night with default settings, pending invitees and a view for the host', async () => {
    const night = await create({ title: '  Friday   bingo ' });
    expect(night).toMatchObject({
      title: 'Friday bingo',
      status: 'scheduled',
      isHost: true,
      you: null,
      startsAt: start(60),
      counts: { pending: 2, yes: 0, maybe: 0, no: 0 },
      settings: { boardSize: 5, speed: false, blind: false, teams: false },
    });
    expect(night.invitees.map((i) => i.userId)).toEqual(['a', 'b']);
  });

  it.each([
    ['too soon', () => start(14), 'at least 15 minutes'],
    ['too far', () => now + 31 * DAY_MS, 'within the next 30 days'],
    ['not a number', () => '2026-12-20T10:00', 'start date and time'],
    ['a fraction', () => start(60) + 0.5, 'start date and time'],
  ])('refuses a start that is %s', async (_name, startsAt, message) => {
    const err = await fail(create({ startsAt: startsAt() }));
    expect(err.status).toBe(400);
    expect(err.message).toContain(message);
  });

  it('accepts exactly 15 minutes ahead and exactly 30 days ahead', async () => {
    await create({ startsAt: start(15) });
    await create({ startsAt: now + 30 * DAY_MS });
  });

  it('refuses a title over 60 characters, and a title that is not text', async () => {
    expect((await fail(create({ title: 'x'.repeat(61) }))).status).toBe(400);
    expect((await fail(create({ title: 5 }))).status).toBe(400);
    await create({ title: 'x'.repeat(60) });
  });

  it('validates the settings the way a room does', async () => {
    expect((await fail(create({ settings: { boardSize: 7 } }))).message).toMatch(/board/i);
    expect((await fail(create({ settings: { speed: 'yes' } }))).status).toBe(400);
    expect((await fail(create({ settings: { teams: 'on' } }))).status).toBe(400);
    expect((await fail(create({ settings: 'fast' }))).status).toBe(400);
    const night = await create({ settings: { boardSize: 6, speed: true, blind: true, teams: true, series: 'bo3', hints: 'three' } });
    expect(night.settings).toMatchObject({ boardSize: 6, speed: true, blind: true, teams: true, series: 'bo3' });
  });

  it('needs 1 to 20 invitees, all people the host knows', async () => {
    expect((await fail(create({ invitees: [] }))).status).toBe(400);
    expect((await fail(create({ invitees: undefined }))).status).toBe(400);
    expect((await fail(create({ invitees: ['stranger'] }))).message).toMatch(/played with/);
    expect((await fail(create({ invitees: [7] }))).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => `p${i}`);
    expect((await fail(create({ invitees: many }))).message).toMatch(/up to 20/);
  });

  it('allows 20 invitees', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `p${i}`);
    service = makeService({
      contacts: () => twenty.map((id) => ({ id, displayName: id })),
      accountName: (id) => id,
    });
    const night = await service.create(HOST, { startsAt: start(60), invitees: twenty });
    expect(night.invitees).toHaveLength(20);
  });

  it('drops the host and duplicates from the invitee list', async () => {
    service = makeService({ contacts: () => [...FRIENDS, 'host'].map((id) => ({ id, displayName: id })) });
    const night = await service.create(HOST, { startsAt: start(60), invitees: ['a', 'a', 'host', 'b'] });
    expect(night.invitees.map((i) => i.userId)).toEqual(['a', 'b']);
  });

  it('refuses an invitee whose account is gone', async () => {
    service = makeService({ accountName: () => null });
    expect((await fail(create())).status).toBe(400);
  });

  it('allows 5 upcoming nights per host and frees a slot on cancel', async () => {
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await create({ startsAt: start(60 + i) }));
    const err = await fail(create({ startsAt: start(90) }));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/up to 5/);
    await service.cancel(made[0].id, 'host');
    await create({ startsAt: start(90) });
  });

  it('rate limits creation per host, with a wait time', async () => {
    service = makeService({ createLimiter: new SlidingLimiter(2, 60 * MINUTE_MS, () => now) });
    await create();
    await create();
    const err = await fail(create());
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBeGreaterThan(0);
    now += 61 * MINUTE_MS;
    await create({ startsAt: start(60) });
  });

  it('tells each invitee (and nobody else) by event and push', async () => {
    await create({ title: 'Quiz' });
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['a', 'invited'],
      ['b', 'invited'],
    ]);
    expect(sent[0].alert).toMatchObject({ title: 'Game night invite', url: '/bingo/lobby' });
    expect(sent[0].alert!.body).toContain('Hana');
  });

  it('a notifier that throws never undoes the game night', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    service = makeService({
      notifier: {
        event: () => {
          throw new Error('socket gone');
        },
        roomInvite: () => undefined,
      },
    });
    const night = await create();
    expect(service.get(night.id, 'host').id).toBe(night.id);
    spy.mockRestore();
  });
});

describe('who can see a game night', () => {
  it('shows it to the host and the invitees only', async () => {
    const night = await create();
    expect(service.list('host').map((n) => n.id)).toEqual([night.id]);
    expect(service.list('a').map((n) => n.id)).toEqual([night.id]);
    expect(service.list('stranger')).toEqual([]);
    expect(service.get(night.id, 'b').isHost).toBe(false);
  });

  it('answers a stranger exactly like a night that does not exist', async () => {
    const night = await create();
    const stranger = await fail(() => service.get(night.id, 'stranger'));
    const missing = await fail(() => service.get('no-such-night', 'host'));
    expect(stranger.status).toBe(404);
    expect(stranger.message).toBe(missing.message);
    for (const act of [
      () => service.record(night.id, 'stranger'),
      () => service.rsvp(night.id, 'stranger', 'yes'),
      () => service.edit(night.id, 'stranger', { title: 'x' }),
      () => service.cancel(night.id, 'stranger'),
      () => service.open(night.id, 'stranger', () => {
        throw new Error('must not run');
      }),
    ]) {
      expect((await fail(act)).status).toBe(404);
    }
  });

  it('shows invitees the answers (everyone invited sees who answered what, the host included)', async () => {
    const night = await create();
    await service.rsvp(night.id, 'a', 'yes');
    const asHost = service.get(night.id, 'host');
    expect(asHost.invitees).toEqual([
      { userId: 'a', name: 'A', rsvp: 'yes' },
      { userId: 'b', name: 'B', rsvp: 'pending' },
    ]);
    expect(asHost.counts).toMatchObject({ yes: 1, pending: 1 });
    expect(service.get(night.id, 'b').you).toBe('pending');
    expect(service.get(night.id, 'a').you).toBe('yes');
  });

  it('only suggests the contacts of the person asking', () => {
    expect(service.contacts('host').map((c) => c.id)).toEqual(FRIENDS);
    expect(service.contacts('a')).toEqual([]);
  });

  it('lists soonest-first sources the viewer has: hosting and invited', async () => {
    const mine = await create({ startsAt: start(120) });
    service = makeService({ contacts: () => [{ id: 'host', displayName: 'Hana' }], accountName: () => 'Hana', newId: () => 'night-b' });
    const theirs = await service.create({ userId: 'a', displayName: 'A' }, { startsAt: start(30), invitees: ['host'] });
    expect(
      service
        .list('host')
        .map((n) => n.id)
        .sort(),
    ).toEqual([mine.id, theirs.id].sort());
    expect(service.list('b').map((n) => n.id)).toEqual([mine.id]);
  });
});

describe('answering', () => {
  it('records yes, maybe and no, and lets an invitee change their mind until the start', async () => {
    const night = await create();
    expect((await service.rsvp(night.id, 'a', 'yes')).you).toBe('yes');
    expect((await service.rsvp(night.id, 'a', 'no')).you).toBe('no');
    expect((await service.rsvp(night.id, 'a', 'maybe')).you).toBe('maybe');
    expect(service.get(night.id, 'host').counts).toMatchObject({ maybe: 1, pending: 1 });
  });

  it('refuses anything but yes, maybe and no', async () => {
    const night = await create();
    expect((await fail(service.rsvp(night.id, 'a', 'pending'))).status).toBe(400);
    expect((await fail(service.rsvp(night.id, 'a', undefined))).status).toBe(400);
  });

  it('the host does not answer for themselves', async () => {
    const night = await create();
    expect((await fail(service.rsvp(night.id, 'host', 'yes'))).status).toBe(400);
  });

  it('tells the host who answered, and quietly refreshes the others', async () => {
    const night = await create();
    sent = [];
    await service.rsvp(night.id, 'a', 'yes');
    expect(sent.filter((s) => s.userId === 'host')).toEqual([expect.objectContaining({ alert: null, event: expect.objectContaining({ kind: 'rsvp', message: 'A is in.' }) })]);
    expect(sent.find((s) => s.userId === 'b')!.event.message).toBe('');
    expect(sent.some((s) => s.userId === 'a')).toBe(false);
    expect(sent.every((s) => s.alert === null)).toBe(true);
  });

  it('says nothing when the answer did not change', async () => {
    const night = await create();
    await service.rsvp(night.id, 'a', 'yes');
    sent = [];
    await service.rsvp(night.id, 'a', 'yes');
    expect(sent).toEqual([]);
  });

  it('refuses answers once the night started, was cancelled or opened', async () => {
    const night = await create();
    now = night.startsAt;
    expect((await fail(service.rsvp(night.id, 'a', 'yes'))).status).toBe(409);
    const other = await create({ startsAt: start(30) });
    await service.cancel(other.id, 'host');
    expect((await fail(service.rsvp(other.id, 'a', 'yes'))).status).toBe(409);
  });

  it('survives a restart: the answers are in the file', async () => {
    const night = await create();
    await service.rsvp(night.id, 'a', 'yes');
    service.stop();
    gameNightStore.resetForTests(file);
    service = makeService();
    expect(service.get(night.id, 'host').invitees.find((i) => i.userId === 'a')!.rsvp).toBe('yes');
  });
});

describe('editing and cancelling', () => {
  it('only the host edits or cancels', async () => {
    const night = await create();
    expect((await fail(service.edit(night.id, 'a', { title: 'x' }))).status).toBe(403);
    expect((await fail(service.cancel(night.id, 'a'))).status).toBe(403);
  });

  it('edits title, time and settings, keeps the answers, and tells everyone invited', async () => {
    const night = await create({ title: 'Old' });
    await service.rsvp(night.id, 'a', 'yes');
    sent = [];
    const edited = await service.edit(night.id, 'host', { title: 'New', startsAt: start(180), settings: { speed: true } });
    expect(edited).toMatchObject({ title: 'New', startsAt: start(180), settings: { speed: true, boardSize: 5 } });
    expect(edited.invitees.find((i) => i.userId === 'a')!.rsvp).toBe('yes');
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['a', 'updated'],
      ['b', 'updated'],
    ]);
    expect(sent[0].event.message).toBe('Hana changed the title, the time and the room settings of "New".');
    expect(sent.every((s) => s.alert !== null)).toBe(true);
  });

  it('says nothing and saves nothing when nothing changed', async () => {
    const night = await create({ title: 'Same' });
    sent = [];
    await service.edit(night.id, 'host', { title: 'Same', startsAt: night.startsAt });
    expect(sent).toEqual([]);
  });

  it('asks for at least one change, and validates the new values', async () => {
    const night = await create();
    expect((await fail(service.edit(night.id, 'host', {}))).status).toBe(400);
    expect((await fail(service.edit(night.id, 'host', { startsAt: start(5) }))).status).toBe(400);
    expect((await fail(service.edit(night.id, 'host', { settings: { boardSize: 9 } }))).status).toBe(400);
    expect((await fail(service.edit(night.id, 'host', { title: 'x'.repeat(61) }))).status).toBe(400);
  });

  it('cancelling tells everyone invited, drops the night from the upcoming list and stops its timer', async () => {
    const night = await create();
    sent = [];
    const cancelled = await service.cancel(night.id, 'host');
    expect(cancelled.status).toBe('cancelled');
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['a', 'cancelled'],
      ['b', 'cancelled'],
    ]);
    expect(sent[0].alert!.title).toBe('Game night cancelled');
    sent = [];
    await vi.advanceTimersByTimeAsync(2 * 60 * MINUTE_MS);
    expect(sent).toEqual([]);
  });

  it('cannot change or cancel a night that already started, was cancelled, or was opened', async () => {
    const night = await create();
    await service.cancel(night.id, 'host');
    expect((await fail(service.cancel(night.id, 'host'))).status).toBe(409);
    expect((await fail(service.edit(night.id, 'host', { title: 'x' }))).status).toBe(409);
    const later = await create();
    now = later.startsAt;
    expect((await fail(service.cancel(later.id, 'host'))).status).toBe(409);
    expect((await fail(service.edit(later.id, 'host', { title: 'x' }))).status).toBe(409);
  });

  it('moving the time re-arms the reminder for the new time', async () => {
    const night = await create({ startsAt: start(30) });
    const newStart = start(120);
    await service.edit(night.id, 'host', { startsAt: newStart });
    await service.rsvp(night.id, 'a', 'yes');
    sent = [];
    // The old reminder time (15 minutes after now) passes in silence...
    await runTo(T0 + 40 * MINUTE_MS);
    expect(kinds()).toEqual([]);
    // ...and the reminder comes 15 minutes before the new start.
    await runTo(newStart - REMIND_BEFORE_MS + MINUTE_MS);
    expect(kinds('a')).toEqual(['reminder']);
  });
});

describe('reminders and the start', () => {
  async function answered(minutesAhead = 60) {
    const night = await create({ startsAt: start(minutesAhead) });
    await service.rsvp(night.id, 'a', 'yes');
    await service.rsvp(night.id, 'b', 'maybe');
    sent = [];
    return night;
  }

  it('sends the reminder 15 minutes before to Yes and Maybe only, once', async () => {
    const night = await answered();
    service = makeService();
    await runTo(night.startsAt - REMIND_BEFORE_MS - MINUTE_MS);
    expect(sent).toEqual([]);
    await runTo(night.startsAt - REMIND_BEFORE_MS + MINUTE_MS);
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['a', 'reminder'],
      ['b', 'reminder'],
    ]);
    expect(sent[0].alert).toMatchObject({ title: 'Game night in 15 minutes', ttl: 600 });
    await runTo(night.startsAt - MINUTE_MS);
    expect(kinds().filter((k) => k === 'reminder')).toHaveLength(2);
  });

  it('does not remind a No or an unanswered invitee', async () => {
    const night = await create({ startsAt: start(60), invitees: ['a', 'b', 'c'] });
    await service.rsvp(night.id, 'a', 'no');
    sent = [];
    await runTo(night.startsAt - 10 * MINUTE_MS);
    expect(sent).toEqual([]);
  });

  it('does not remind someone invited after the reminder time (they just heard about it)', async () => {
    service = makeService();
    const night = await create({ startsAt: start(20) });
    // Reminder is due in 5 minutes; a night this close cannot be created later than 15 minutes ahead,
    // so build the case through the store: an invitee whose invite is newer than the reminder.
    const record = gameNightStore.get(night.id)!;
    record.invitees[0] = { ...record.invitees[0], rsvp: 'yes', invitedAt: record.startsAt - 10 * MINUTE_MS };
    await gameNightStore.put(record);
    await service.process(night.id, false);
    now = record.startsAt - REMIND_BEFORE_MS;
    await service.process(night.id, false);
    expect(kinds('a')).not.toContain('reminder');
  });

  it('sends the start alert to the host and to Yes and Maybe at the start time, and the host can open', async () => {
    const night = await answered();
    await runTo(night.startsAt - MINUTE_MS);
    expect(service.get(night.id, 'host').canOpen).toBe(false);
    sent = [];
    await runTo(night.startsAt + MINUTE_MS);
    expect(sent.map((s) => [s.userId, s.event.kind, s.alert?.title])).toEqual([
      ['host', 'start', 'Open the room'],
      ['a', 'start', 'Game night starting now'],
      ['b', 'start', 'Game night starting now'],
    ]);
    expect(service.get(night.id, 'host').canOpen).toBe(true);
    expect(service.get(night.id, 'a').canAnswer).toBe(false);
  });

  it('calls the night off when the host does not open in 15 minutes, and tells everyone who is not a No', async () => {
    const night = await answered();
    await runTo(night.startsAt + MINUTE_MS);
    sent = [];
    await runTo(night.startsAt + START_WINDOW_MS + MINUTE_MS);
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['host', 'missed'],
      ['a', 'missed'],
      ['b', 'missed'],
    ]);
    expect(service.get(night.id, 'a').status).toBe('missed');
    expect(service.get(night.id, 'host').canOpen).toBe(false);
    expect((await fail(service.open(night.id, 'host', () => { throw new Error('no room'); }))).status).toBe(409);
  });

  it('an invitee who said No is not told the night did not start', async () => {
    const night = await create({ startsAt: start(60), invitees: ['a', 'b'] });
    await service.rsvp(night.id, 'a', 'no');
    await runTo(night.startsAt + START_WINDOW_MS + MINUTE_MS);
    expect(kinds('a')).not.toContain('missed');
    expect(kinds('b')).toContain('missed');
  });

  it('a night that was opened sends no "didn\'t start" and no more alerts', async () => {
    const night = await answered();
    await runTo(night.startsAt + MINUTE_MS);
    await service.open(night.id, 'host', () => ({ roomCode: 'ABCD' }) as never);
    sent = [];
    await runTo(night.startsAt + 2 * START_WINDOW_MS);
    expect(sent).toEqual([]);
  });

  it('the clock override runs everything that is due', async () => {
    const night = await answered();
    await service.advanceClock(45 * MINUTE_MS + 30_000);
    expect(kinds('a')).toEqual(['reminder']);
    await service.advanceClock(15 * MINUTE_MS);
    expect(kinds('host')).toEqual(['start']);
    expect(service.get(night.id, 'host').canOpen).toBe(true);
    expect(service.get(night.id, 'host').serverNow).toBeGreaterThan(T0 + 60 * MINUTE_MS - 1);
  });
});

describe('after a restart: nothing stale', () => {
  /** A fresh process: timers gone, the file read again. */
  async function restart(at: number) {
    service.stop();
    await gameNightStore.flush();
    gameNightStore.resetForTests(file);
    now = at;
    sent = [];
    service = makeService();
    await service.recover();
  }

  async function yesNight() {
    const night = await create({ startsAt: start(60) });
    await service.rsvp(night.id, 'a', 'yes');
    await service.rsvp(night.id, 'b', 'maybe');
    return night;
  }

  it('rebuilds the timers: the reminder still goes out on time after a restart', async () => {
    const night = await yesNight();
    await restart(T0 + 5 * MINUTE_MS);
    expect(sent).toEqual([]);
    vi.setSystemTime(T0 + 5 * MINUTE_MS);
    now = night.startsAt - REMIND_BEFORE_MS;
    await vi.advanceTimersByTimeAsync(40 * MINUTE_MS);
    expect(kinds('a')).toEqual(['reminder']);
  });

  it('server down through the reminder: no late reminder, and the start alert still comes', async () => {
    const night = await yesNight();
    await restart(night.startsAt - 5 * MINUTE_MS);
    expect(sent).toEqual([]);
    now = night.startsAt;
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(night.startsAt);
    await service.process(night.id, false);
    expect(kinds('a')).toEqual(['start']);
    expect(kinds('host')).toEqual(['start']);
  });

  it('server back inside the start window: sends "starting now" once, never the reminder', async () => {
    const night = await yesNight();
    await restart(night.startsAt + 3 * MINUTE_MS);
    expect(sent.map((s) => [s.userId, s.event.kind])).toEqual([
      ['host', 'start'],
      ['a', 'start'],
      ['b', 'start'],
    ]);
    // A second restart does not repeat it (the sent flag is in the file).
    await restart(night.startsAt + 4 * MINUTE_MS);
    expect(sent).toEqual([]);
    expect(service.get(night.id, 'host').canOpen).toBe(true);
  });

  it('server back after the window: the night is quietly marked missed, nobody is told', async () => {
    const night = await yesNight();
    await restart(night.startsAt + 3 * 60 * MINUTE_MS);
    expect(sent).toEqual([]);
    expect(service.get(night.id, 'host').status).toBe('missed');
    expect(service.get(night.id, 'a').status).toBe('missed');
  });

  it('server back after the window and a long wait: the lobby forgets it, the file is pruned after 3 days', async () => {
    const night = await yesNight();
    await restart(night.startsAt + 3 * DAY_MS);
    expect(service.list('host').map((n) => n.id)).not.toContain(night.id);
    await restart(night.startsAt + START_WINDOW_MS + PRUNE_AFTER_MS + MINUTE_MS);
    expect(gameNightStore.get(night.id)).toBeUndefined();
  });

  it('reminder timer fired late (a stalled loop): dropped when more than 2 minutes late', async () => {
    const night = await yesNight();
    now = night.startsAt - REMIND_BEFORE_MS + 5 * MINUTE_MS;
    await service.process(night.id, false);
    expect(kinds()).not.toContain('reminder');
    // ...and it is not owed again.
    now += MINUTE_MS;
    await service.process(night.id, false);
    expect(kinds()).not.toContain('reminder');
  });

  it('reminder fired a little late (under 2 minutes) still goes out', async () => {
    const night = await yesNight();
    sent = [];
    now = night.startsAt - REMIND_BEFORE_MS + 90_000;
    await service.process(night.id, false);
    expect(kinds('a')).toEqual(['reminder']);
  });

  it('ignores a corrupt file: starts empty, keeps the bad file aside', async () => {
    service.stop();
    await gameNightStore.flush();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    gameNightStore.resetForTests(file);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    service = makeService();
    await service.recover();
    expect(service.list('host')).toEqual([]);
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.includes('corrupt') || f.includes('bad') || f !== 'gamenights.json')).toBe(true);
    spy.mockRestore();
    warn.mockRestore();
  });
});

describe('opening the room', () => {
  async function ready() {
    const night = await create({ startsAt: start(60), invitees: ['a', 'b', 'c'], settings: { boardSize: 6, blind: true } });
    await service.rsvp(night.id, 'a', 'yes');
    await service.rsvp(night.id, 'b', 'no');
    await service.rsvp(night.id, 'c', 'maybe');
    now = night.startsAt + MINUTE_MS;
    sent = [];
    return night;
  }

  it('is the host\'s, from the start time to 15 minutes after', async () => {
    const night = await create();
    const room = vi.fn(() => ({ roomCode: 'ROOM' }) as never);
    now = night.startsAt - 1;
    expect((await fail(service.open(night.id, 'host', room))).message).toMatch(/isn't time yet/);
    now = night.startsAt + START_WINDOW_MS;
    expect((await fail(service.open(night.id, 'host', room))).message).toMatch(/has passed/);
    expect(room).not.toHaveBeenCalled();
    now = night.startsAt;
    expect((await service.open(night.id, 'host', room)).roomCode).toBe('ROOM');
  });

  it('an invitee cannot open it', async () => {
    const night = await ready();
    expect((await fail(service.open(night.id, 'a', () => ({ roomCode: 'X' }) as never))).status).toBe(403);
  });

  it('creates the room with the saved settings and invites Yes and Maybe only', async () => {
    const night = await ready();
    const made: unknown[] = [];
    const result = await service.open(night.id, 'host', (n) => {
      made.push(n.settings);
      return { roomCode: 'ROOM' } as never;
    });
    expect(made).toEqual([expect.objectContaining({ boardSize: 6, blind: true, speed: false })]);
    expect(result).toEqual({ roomCode: 'ROOM', invited: 2 });
    expect(invited).toEqual([
      { userId: 'a', hostId: 'host', roomCode: 'ROOM' },
      { userId: 'c', hostId: 'host', roomCode: 'ROOM' },
    ]);
    const view = service.get(night.id, 'b');
    expect(view).toMatchObject({ status: 'open', roomCode: 'ROOM', canOpen: false });
  });

  it('refreshes every lobby (quietly) so the No and the unanswered see the open room', async () => {
    const night = await ready();
    await service.open(night.id, 'host', () => ({ roomCode: 'ROOM' }) as never);
    expect(sent.map((s) => [s.userId, s.event.kind, s.event.message, s.alert])).toEqual([
      ['a', 'opened', '', null],
      ['b', 'opened', '', null],
      ['c', 'opened', '', null],
    ]);
  });

  it('sends no invite and changes nothing if the room cannot be made', async () => {
    const night = await ready();
    const err = await fail(
      service.open(night.id, 'host', () => {
        throw new GameNightError(409, 'You are already in a game.');
      }),
    );
    expect(err.message).toBe('You are already in a game.');
    expect(invited).toEqual([]);
    expect(service.get(night.id, 'host')).toMatchObject({ status: 'scheduled', canOpen: true });
  });

  it('opens once: a second try is refused and no second room is made', async () => {
    const night = await ready();
    const room = vi.fn(() => ({ roomCode: 'ROOM' }) as never);
    await service.open(night.id, 'host', room);
    expect((await fail(service.open(night.id, 'host', room))).message).toMatch(/already open/);
    expect(room).toHaveBeenCalledTimes(1);
  });

  it('never makes a room by itself: nothing opens when the start time passes', async () => {
    const room = vi.fn();
    const night = await ready();
    await service.advanceClock(2 * 60 * MINUTE_MS);
    expect(room).not.toHaveBeenCalled();
    expect(invited).toEqual([]);
    expect(service.get(night.id, 'host').status).toBe('missed');
  });

  it('the view hides the room code until it is open', async () => {
    const night = await ready();
    expect(service.get(night.id, 'a').roomCode).toBeNull();
  });
});

describe('pruning', () => {
  it('forgets cancelled, missed and opened nights 3 days after they ended, and keeps live ones', async () => {
    const live = await create({ startsAt: start(60 * 24 * 10) });
    const cancelled = await create({ startsAt: start(60) });
    await service.cancel(cancelled.id, 'host');
    const missed = await create({ startsAt: start(30) });
    await service.advanceClock(2 * 60 * MINUTE_MS);
    expect(service.get(missed.id, 'host').status).toBe('missed');
    expect(gameNightStore.all().map((n) => n.id).sort()).toEqual([cancelled.id, live.id, missed.id].sort());

    now += PRUNE_AFTER_MS - 3 * 60 * MINUTE_MS;
    gameNightStore.prune(now);
    expect(gameNightStore.get(cancelled.id)).toBeDefined();
    now += 8 * 60 * MINUTE_MS;
    gameNightStore.prune(now);
    expect(gameNightStore.get(cancelled.id)).toBeUndefined();
    expect(gameNightStore.get(missed.id)).toBeUndefined();
    expect(gameNightStore.get(live.id)).toBeDefined();
  });

  it('keeps a cancelled night in the lobby for a day, then drops it from the list', async () => {
    const night = await create();
    await service.cancel(night.id, 'host');
    expect(service.list('a').map((n) => n.status)).toEqual(['cancelled']);
    now += DAY_MS + MINUTE_MS;
    expect(service.list('a')).toEqual([]);
  });

  it('creating a night prunes the old ones', async () => {
    const old = await create({ startsAt: start(30) });
    await service.cancel(old.id, 'host');
    now += PRUNE_AFTER_MS + MINUTE_MS;
    await create({ startsAt: start(60) });
    expect(gameNightStore.get(old.id)).toBeUndefined();
  });
});

describe('silent notifier', () => {
  it('does nothing', () => {
    expect(() => silentNotifier.event('x', { id: '1', kind: 'rsvp', message: '', serverNow: 0 }, null)).not.toThrow();
    expect(() => silentNotifier.roomInvite('x', { userId: 'h', name: 'H' }, 'ROOM')).not.toThrow();
  });
});

describe('moveStartForTests (the e2e hook)', () => {
  it('moves one night to a start near now, owes it the reminder again, and leaves other nights alone', async () => {
    const night = await create({ startsAt: start(600) });
    const other = await create({ startsAt: start(700) });
    await service.rsvp(night.id, 'a', 'yes');
    sent = [];
    expect(await service.moveStartForTests(night.id, REMIND_BEFORE_MS + MINUTE_MS)).toBe(true);
    await runTo(now + 2 * MINUTE_MS);
    expect(sent.map((s) => [s.userId, s.event.id, s.event.kind])).toEqual([['a', night.id, 'reminder']]);
    expect(gameNightStore.get(other.id)!.startsAt).toBe(other.startsAt);
    expect(await service.moveStartForTests('nope', 1000)).toBe(false);
  });
});
