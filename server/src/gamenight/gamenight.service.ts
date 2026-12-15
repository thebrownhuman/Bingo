import { randomUUID } from 'crypto';
import { userStore } from '../db/userStore';
import { isGuestId } from '../guest/guest.identity';
import type { PushAlert } from '../push/push.service';
import type { PartyState } from '../types';
import { contactsOf } from './gamenight.contacts';
import { gameNightStore } from './gamenight.store';
import {
  Contact,
  ENDED_VISIBLE_MS,
  GameNight,
  GameNightError,
  GameNightEvent,
  GameNightEventKind,
  GameNightSettings,
  GameNightView,
  Invitee,
  MAX_UPCOMING_PER_HOST,
  MINUTE_MS,
  NOT_FOUND_ERROR,
  REMIND_BEFORE_MS,
  RSVP_ANSWERS,
  Rsvp,
  RsvpAnswer,
  START_WINDOW_MS,
  STALE_GRACE_MS,
} from './gamenight.types';
import { INVITEES_FORMAT_ERROR, parseGameNightSettings, parseInviteeIds, parseStart, parseTitle } from './gamenight.validate';

export const CREATE_RATE_ERROR = 'You have scheduled a lot of game nights just now. Try again later.';
export const MUTATE_RATE_ERROR = 'Slow down a little and try again.';
export const TOO_MANY_UPCOMING_ERROR = `You can have up to ${MAX_UPCOMING_PER_HOST} upcoming game nights. Cancel one first.`;
export const NOT_A_FRIEND_ERROR = 'You can only invite people you have played with.';
export const NOT_HOST_ERROR = 'Only the host can do that.';
export const NOT_INVITED_ERROR = 'Only the host can answer for themselves: the host is always in.';
export const ENDED_ERROR = 'This game night is over.';
export const STARTED_ERROR = 'This game night has already started.';
export const ANSWER_ERROR = 'Answer yes, maybe or no.';
export const TOO_EARLY_ERROR = "It isn't time yet. You can open the room at the start time.";
export const TOO_LATE_ERROR = 'The time to open the room has passed.';
export const ALREADY_OPEN_ERROR = 'The room is already open.';
export const NOTHING_TO_CHANGE_ERROR = 'Change the title, the time or the settings.';

/** `setTimeout` can't wait longer than this (about 24.8 days); a longer wait re-arms itself when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** How long the lobby keeps showing a game night that is over. */
const OPEN_VISIBLE_MS = 3 * 60 * MINUTE_MS;

/** An alert's life on a phone that is off: a reminder is useless after the start, an invite is good for hours. */
const INVITE_ALERT_TTL_S = 6 * 3600;
const REMINDER_ALERT_TTL_S = 10 * 60;
const START_ALERT_TTL_S = 10 * 60;
const END_ALERT_TTL_S = 3600;

/**
 * Where the service tells people things. The socket layer supplies the real
 * one (a connected player gets an in-app event; one who isn't looking and
 * has a push device also gets the alert); tests supply a recorder.
 */
export interface GameNightNotifier {
  /** `event` goes to the account's live socket; `alert` is the push for an account that isn't looking. */
  event(userId: string, event: GameNightEvent, alert: PushAlert | null): void;
  /** The normal in-app invite (`invite:received`) and its push to a room the host just opened. */
  roomInvite(userId: string, host: { userId: string; name: string }, roomCode: string): void;
}

export const silentNotifier: GameNightNotifier = { event: () => undefined, roomInvite: () => undefined };

/** Sliding-window limiter, per key, in memory. */
export class SlidingLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a hit and returns 0, or refuses (nothing recorded) and returns how long to wait. */
  take(key: string): number {
    const at = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t + this.windowMs > at);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return recent[0] + this.windowMs - at;
    }
    recent.push(at);
    this.hits.set(key, recent);
    return 0;
  }
}

export interface GameNightDeps {
  /** Server time, epoch ms. */
  now: () => number;
  notifier: GameNightNotifier;
  /** The people `userId` may invite. */
  contacts: (userId: string) => Contact[];
  /** The account's display name, or null when it is not an account (gone, a guest, a bot). */
  accountName: (userId: string) => string | null;
  newId: () => string;
  createLimiter: SlidingLimiter;
  mutateLimiter: SlidingLimiter;
}

function defaultDeps(): GameNightDeps {
  return {
    now: () => Date.now(),
    notifier: silentNotifier,
    contacts: contactsOf,
    accountName: (userId) => (isGuestId(userId) ? null : (userStore.byId(userId)?.displayName ?? null)),
    newId: () => randomUUID(),
    createLimiter: new SlidingLimiter(10, 60 * MINUTE_MS),
    mutateLimiter: new SlidingLimiter(60, 10 * MINUTE_MS),
  };
}

export interface CreateInput {
  title?: unknown;
  startsAt?: unknown;
  settings?: unknown;
  invitees?: unknown;
}

export interface EditInput {
  title?: unknown;
  startsAt?: unknown;
  settings?: unknown;
}

const label = (night: Pick<GameNight, 'title' | 'hostName'>): string => (night.title ? `"${night.title}"` : `${night.hostName}'s game night`);
const isMember = (night: GameNight, userId: string): boolean => night.hostId === userId || night.invitees.some((i) => i.userId === userId);
const tagOf = (night: GameNight): string => `bingo-gamenight-${night.id}`;

/**
 * The game night scheduler: creates, edits, cancels and opens game nights,
 * keeps RSVPs, and runs the timers for the reminder, the start alert and the
 * "didn't start" call.
 *
 * Time rules (see `process`):
 *  - the reminder goes to Yes and Maybe 15 minutes before the start;
 *  - the start alert goes to the host and to Yes and Maybe at the start;
 *  - the host may open the room from the start until START_WINDOW_MS later;
 *    after that the night is called off (`missed`) and everyone is told.
 * Nothing is sent late: an alert more than STALE_GRACE_MS after its due time
 * is dropped, and after a restart (`recover`) only the start alert can still
 * go out, and only inside the start window.
 */
export class GameNightService {
  private deps: GameNightDeps;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Test hook: added to the clock (the e2e server moves it to skip waiting). */
  private skewMs = 0;

  constructor(deps: Partial<GameNightDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  private now(): number {
    return this.deps.now() + this.skewMs;
  }

  /** Swaps parts of the wiring: the socket layer sets the notifier, tests set the clock. */
  configure(deps: Partial<GameNightDeps>): void {
    this.deps = { ...this.deps, ...deps };
  }

  setNotifier(notifier: GameNightNotifier): void {
    this.deps.notifier = notifier;
  }

  // ---------------------------------------------------------------- views

  private view(night: GameNight, userId: string): GameNightView {
    const now = this.now();
    const counts: Record<Rsvp, number> = { pending: 0, yes: 0, maybe: 0, no: 0 };
    for (const i of night.invitees) counts[i.rsvp] += 1;
    const isHost = night.hostId === userId;
    const mine = night.invitees.find((i) => i.userId === userId);
    return {
      id: night.id,
      title: night.title,
      startsAt: night.startsAt,
      status: night.status,
      hostId: night.hostId,
      hostName: userStore.byId(night.hostId)?.displayName ?? night.hostName,
      isHost,
      you: isHost ? null : (mine?.rsvp ?? null),
      settings: { ...night.settings },
      invitees: night.invitees.map((i) => ({ userId: i.userId, name: userStore.byId(i.userId)?.displayName ?? i.name, rsvp: i.rsvp })),
      counts,
      roomCode: night.status === 'open' ? night.roomCode : null,
      canOpen: isHost && night.status === 'scheduled' && now >= night.startsAt && now < night.startsAt + START_WINDOW_MS,
      canAnswer: !isHost && !!mine && night.status === 'scheduled' && now < night.startsAt,
      openUntil: night.startsAt + START_WINDOW_MS,
      serverNow: now,
    };
  }

  /** Whether the lobby still lists this night. */
  private listed(night: GameNight): boolean {
    const now = this.now();
    switch (night.status) {
      case 'scheduled':
        return true;
      case 'open':
        return now < (night.openedAt ?? night.startsAt) + OPEN_VISIBLE_MS;
      default:
        return now < (night.endedAt ?? night.updatedAt) + ENDED_VISIBLE_MS;
    }
  }

  /** The viewer's game nights: ones they host and ones they are invited to, soonest first. */
  list(userId: string): GameNightView[] {
    return gameNightStore
      .all()
      .filter((n) => isMember(n, userId) && this.listed(n))
      .map((n) => this.view(n, userId));
  }

  /** One game night, only for its host and invitees. Anyone else gets the same "no such game night" as for an id that doesn't exist. */
  get(id: string, userId: string): GameNightView {
    return this.view(this.requireMember(id, userId), userId);
  }

  /** The raw record for the calendar file; same privacy as `get`. */
  record(id: string, userId: string): GameNight {
    return this.requireMember(id, userId);
  }

  contacts(userId: string): Contact[] {
    return this.deps.contacts(userId);
  }

  private requireMember(id: string, userId: string): GameNight {
    const night = typeof id === 'string' ? gameNightStore.get(id) : undefined;
    if (!night || !isMember(night, userId)) throw new GameNightError(404, NOT_FOUND_ERROR);
    return night;
  }

  private requireHost(id: string, userId: string): GameNight {
    const night = this.requireMember(id, userId);
    if (night.hostId !== userId) throw new GameNightError(403, NOT_HOST_ERROR);
    return night;
  }

  private takeMutation(userId: string): void {
    const wait = this.deps.mutateLimiter.take(userId);
    if (wait > 0) throw new GameNightError(429, MUTATE_RATE_ERROR, wait);
  }

  // ------------------------------------------------------------ mutations

  async create(host: { userId: string; displayName: string }, input: CreateInput): Promise<GameNightView> {
    const now = this.now();
    const startsAt = parseStart(input.startsAt, now);
    const title = input.title === undefined ? '' : parseTitle(input.title);
    const settings = parseGameNightSettings(input.settings);
    const ids = parseInviteeIds(input.invitees, host.userId);
    const known = new Set(this.deps.contacts(host.userId).map((c) => c.id));
    if (ids.some((id) => !known.has(id))) throw new GameNightError(400, NOT_A_FRIEND_ERROR);
    const invitees: Invitee[] = ids.map((id) => {
      const name = this.deps.accountName(id);
      if (name === null) throw new GameNightError(400, INVITEES_FORMAT_ERROR);
      return { userId: id, name, rsvp: 'pending', invitedAt: now, answeredAt: null };
    });
    const upcoming = gameNightStore.all().filter((n) => n.hostId === host.userId && n.status === 'scheduled').length;
    if (upcoming >= MAX_UPCOMING_PER_HOST) throw new GameNightError(409, TOO_MANY_UPCOMING_ERROR);
    const wait = this.deps.createLimiter.take(host.userId);
    if (wait > 0) throw new GameNightError(429, CREATE_RATE_ERROR, wait);

    const night: GameNight = {
      id: this.deps.newId(),
      hostId: host.userId,
      hostName: host.displayName,
      title,
      startsAt,
      settings,
      invitees,
      status: 'scheduled',
      createdAt: now,
      updatedAt: now,
      remindedAt: null,
      startAlertAt: null,
      roomCode: null,
      openedAt: null,
      endedAt: null,
    };
    gameNightStore.prune(now);
    await gameNightStore.put(night);
    this.arm(night);
    for (const invitee of night.invitees) {
      this.tell(invitee.userId, night, 'invited', `${night.hostName} invited you to ${title ? `"${title}"` : 'a game night'}.`, {
        title: 'Game night invite',
        body: `${night.hostName} invited you${title ? ` to "${title}"` : ''}. Answer Yes, Maybe or No in the lobby.`,
        ttl: INVITE_ALERT_TTL_S,
      });
    }
    return this.view(night, host.userId);
  }

  async edit(id: string, userId: string, input: EditInput): Promise<GameNightView> {
    const night = this.requireHost(id, userId);
    this.requireOpenForChanges(night);
    this.takeMutation(userId);
    if (input.title === undefined && input.startsAt === undefined && input.settings === undefined) {
      throw new GameNightError(400, NOTHING_TO_CHANGE_ERROR);
    }
    const now = this.now();
    const changes: string[] = [];
    const next: GameNight = structuredClone(night);
    if (input.title !== undefined) {
      const title = parseTitle(input.title);
      if (title !== night.title) {
        next.title = title;
        changes.push('the title');
      }
    }
    if (input.startsAt !== undefined) {
      const startsAt = parseStart(input.startsAt, now);
      if (startsAt !== night.startsAt) {
        next.startsAt = startsAt;
        // The reminder and the start alert are owed for the new time.
        next.remindedAt = null;
        next.startAlertAt = null;
        changes.push('the time');
      }
    }
    if (input.settings !== undefined) {
      const settings = parseGameNightSettings(input.settings, night.settings);
      if (JSON.stringify(settings) !== JSON.stringify(night.settings)) {
        next.settings = settings;
        changes.push('the room settings');
      }
    }
    if (changes.length === 0) return this.view(night, userId);
    next.updatedAt = now;
    await gameNightStore.put(next);
    this.arm(next);
    const what = changes.length === 1 ? changes[0] : `${changes.slice(0, -1).join(', ')} and ${changes[changes.length - 1]}`;
    for (const invitee of next.invitees) {
      this.tell(invitee.userId, next, 'updated', `${next.hostName} changed ${what} of ${label(next)}.`, {
        title: 'Game night changed',
        body: `${next.hostName} changed ${what} of ${label(next)}. Check the lobby for the new details.`,
        ttl: INVITE_ALERT_TTL_S,
      });
    }
    return this.view(next, userId);
  }

  async cancel(id: string, userId: string): Promise<GameNightView> {
    const night = this.requireHost(id, userId);
    this.requireOpenForChanges(night);
    this.takeMutation(userId);
    const now = this.now();
    const next: GameNight = { ...structuredClone(night), status: 'cancelled', endedAt: now, updatedAt: now };
    await gameNightStore.put(next);
    this.disarm(id);
    for (const invitee of next.invitees) {
      this.tell(invitee.userId, next, 'cancelled', `${next.hostName} cancelled ${label(next)}.`, {
        title: 'Game night cancelled',
        body: `${next.hostName} cancelled ${label(next)}.`,
        ttl: INVITE_ALERT_TTL_S,
      });
    }
    return this.view(next, userId);
  }

  async rsvp(id: string, userId: string, answer: unknown): Promise<GameNightView> {
    const night = this.requireMember(id, userId);
    if (night.hostId === userId) throw new GameNightError(400, NOT_INVITED_ERROR);
    if (!RSVP_ANSWERS.includes(answer as RsvpAnswer)) throw new GameNightError(400, ANSWER_ERROR);
    if (night.status !== 'scheduled') throw new GameNightError(409, ENDED_ERROR);
    if (this.now() >= night.startsAt) throw new GameNightError(409, STARTED_ERROR);
    this.takeMutation(userId);
    const next = structuredClone(night);
    const mine = next.invitees.find((i) => i.userId === userId)!;
    if (mine.rsvp === answer) return this.view(night, userId);
    mine.rsvp = answer as RsvpAnswer;
    mine.answeredAt = this.now();
    next.updatedAt = mine.answeredAt;
    await gameNightStore.put(next);
    const name = userStore.byId(userId)?.displayName ?? mine.name;
    const word = { yes: 'is in', maybe: 'might come', no: "can't come" }[answer as RsvpAnswer];
    // The host hears it as a line; everyone else's lobby just refreshes.
    this.tell(next.hostId, next, 'rsvp', `${name} ${word}.`, null);
    for (const other of next.invitees) if (other.userId !== userId) this.tell(other.userId, next, 'rsvp', '', null);
    return this.view(next, userId);
  }

  /**
   * The host opens the room, at the start time or within START_WINDOW_MS after.
   * `createRoom` makes the room (hosted by the caller, with the saved
   * settings: see gamenight.room.ts) and seats and joins the host; if it
   * throws, nothing changes. Everyone who said Yes or Maybe then gets the
   * normal in-app invite. Nobody is invited before this: no room is ever
   * made without its host present.
   */
  async open(id: string, userId: string, createRoom: (night: GameNight) => PartyState): Promise<{ roomCode: string; invited: number }> {
    const night = this.requireHost(id, userId);
    if (night.status === 'open') throw new GameNightError(409, ALREADY_OPEN_ERROR);
    if (night.status !== 'scheduled') throw new GameNightError(409, ENDED_ERROR);
    const now = this.now();
    if (now < night.startsAt) throw new GameNightError(409, TOO_EARLY_ERROR);
    if (now >= night.startsAt + START_WINDOW_MS) throw new GameNightError(409, TOO_LATE_ERROR);
    const party = createRoom(night);
    const next: GameNight = { ...structuredClone(night), status: 'open', roomCode: party.roomCode, openedAt: now, endedAt: now, updatedAt: now };
    this.disarm(id);
    await gameNightStore.put(next);
    let invited = 0;
    for (const invitee of next.invitees) {
      if (invitee.rsvp !== 'yes' && invitee.rsvp !== 'maybe') continue;
      this.deps.notifier.roomInvite(invitee.userId, { userId: next.hostId, name: next.hostName }, party.roomCode);
      invited += 1;
    }
    // Every lobby learns the room is open (the "No" and the unanswered can still join).
    for (const invitee of next.invitees) this.tell(invitee.userId, next, 'opened', '', null);
    return { roomCode: party.roomCode, invited };
  }

  private requireOpenForChanges(night: GameNight): void {
    if (night.status !== 'scheduled') throw new GameNightError(409, ENDED_ERROR);
    if (this.now() >= night.startsAt) throw new GameNightError(409, STARTED_ERROR);
  }

  // -------------------------------------------------------------- notices

  private tell(userId: string, night: GameNight, kind: GameNightEventKind, message: string, alert: { title: string; body: string; ttl: number } | null): void {
    const event: GameNightEvent = { id: night.id, kind, message, serverNow: this.now() };
    const push: PushAlert | null = alert ? { ...alert, tag: tagOf(night), url: '/bingo/lobby' } : null;
    try {
      this.deps.notifier.event(userId, event, push);
    } catch (err) {
      // A broken socket or push must never undo a game night change.
      console.error('[gamenight] could not notify:', err);
    }
  }

  // --------------------------------------------------------------- timers

  /** When the next thing is due for a scheduled night, or null. */
  private nextDue(night: GameNight): number | null {
    if (night.status !== 'scheduled') return null;
    const due: number[] = [];
    if (night.remindedAt === null) due.push(night.startsAt - REMIND_BEFORE_MS);
    if (night.startAlertAt === null) due.push(night.startsAt);
    due.push(night.startsAt + START_WINDOW_MS);
    return Math.min(...due);
  }

  private disarm(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  /** Sets (or resets) the one timer a night needs: for whatever is due next. */
  private arm(night: GameNight): void {
    this.disarm(night.id);
    const due = this.nextDue(night);
    if (due === null) return;
    const delay = Math.min(Math.max(0, due - this.now()), MAX_TIMER_MS);
    const timer = setTimeout(() => void this.process(night.id, false), delay);
    timer.unref?.();
    this.timers.set(night.id, timer);
  }

  /**
   * Does what is due for a night. `recovering` is true on boot, when the
   * server may have been down through some of it: then a reminder is only
   * marked done, never sent, and the start alert is sent only inside the
   * start window.
   */
  async process(id: string, recovering: boolean): Promise<void> {
    const night = gameNightStore.get(id);
    if (!night || night.status !== 'scheduled') {
      this.disarm(id);
      return;
    }
    const now = this.now();
    const next = structuredClone(night);
    let changed = false;

    const remindAt = night.startsAt - REMIND_BEFORE_MS;
    if (next.remindedAt === null && now >= remindAt) {
      next.remindedAt = now;
      changed = true;
      if (!recovering && now - remindAt <= STALE_GRACE_MS && now < night.startsAt) this.sendReminder(next, remindAt);
    }
    if (next.startAlertAt === null && now >= night.startsAt) {
      next.startAlertAt = now;
      changed = true;
      if (now < night.startsAt + START_WINDOW_MS) this.sendStart(next);
    }
    const missedAt = night.startsAt + START_WINDOW_MS;
    if (now >= missedAt) {
      next.status = 'missed';
      next.endedAt = now;
      next.updatedAt = now;
      changed = true;
      if (!recovering && now - missedAt <= STALE_GRACE_MS) this.sendMissed(next);
    }
    // The next timer is set before the save finishes: memory is already current, and a slow disk must not delay it.
    const saved = changed ? gameNightStore.put(next) : Promise.resolve();
    this.arm(next);
    await saved;
  }

  private sendReminder(night: GameNight, remindAt: number): void {
    for (const invitee of night.invitees) {
      // Someone invited after the reminder was due has just been told about it.
      if (invitee.invitedAt >= remindAt) continue;
      if (invitee.rsvp !== 'yes' && invitee.rsvp !== 'maybe') continue;
      this.tell(invitee.userId, night, 'reminder', `${label(night)} starts in 15 minutes.`, {
        title: 'Game night in 15 minutes',
        body: `${label(night)} starts in 15 minutes. ${night.hostName} will open the room.`,
        ttl: REMINDER_ALERT_TTL_S,
      });
    }
  }

  private sendStart(night: GameNight): void {
    this.tell(night.hostId, night, 'start', `Time to open the room for ${label(night)}.`, {
      title: 'Open the room',
      body: `${label(night)} is starting. Open the room so everyone can join.`,
      ttl: START_ALERT_TTL_S,
    });
    for (const invitee of night.invitees) {
      if (invitee.rsvp !== 'yes' && invitee.rsvp !== 'maybe') continue;
      this.tell(invitee.userId, night, 'start', `${label(night)} is starting. ${night.hostName} will open the room.`, {
        title: 'Game night starting now',
        body: `${label(night)} is starting. You'll get an invite when ${night.hostName} opens the room.`,
        ttl: START_ALERT_TTL_S,
      });
    }
  }

  /** Everyone invited who didn't say No, and the host, hear that it did not happen. */
  private sendMissed(night: GameNight): void {
    this.tell(night.hostId, night, 'missed', `You didn't open the room in time, so ${label(night)} did not start.`, {
      title: "Game night didn't start",
      body: `You didn't open the room in time, so ${label(night)} was called off.`,
      ttl: END_ALERT_TTL_S,
    });
    for (const invitee of night.invitees) {
      if (invitee.rsvp === 'no') continue;
      this.tell(invitee.userId, night, 'missed', `${label(night)} did not start: ${night.hostName} didn't open the room.`, {
        title: "Game night didn't start",
        body: `${night.hostName} didn't open the room, so ${label(night)} was called off.`,
        ttl: END_ALERT_TTL_S,
      });
    }
  }

  /**
   * Boot: forget old nights and rebuild the timers from the file. Nothing
   * stale is sent (see `process`).
   */
  async recover(): Promise<void> {
    gameNightStore.prune(this.now());
    for (const night of gameNightStore.all()) {
      if (night.status === 'scheduled') await this.process(night.id, true);
    }
  }

  /** Stops every timer (server shutdown). */
  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Tests and the e2e server: runs the clock `ms` ahead and does what is now due, as if that time had passed. */
  async advanceClock(ms: number): Promise<void> {
    this.skewMs += ms;
    for (const night of gameNightStore.all()) if (night.status === 'scheduled') await this.process(night.id, false);
    gameNightStore.prune(this.now());
  }

  /**
   * The e2e server only: moves one scheduled night's start to `startsInMs` from now (no 15-minute rule),
   * owes it its reminder and start alert again, and re-arms its timers. Unlike `advanceClock` it touches
   * that night alone, so parallel e2e tests on one server don't move each other's nights.
   */
  async moveStartForTests(id: string, startsInMs: number): Promise<boolean> {
    const night = gameNightStore.get(id);
    if (!night || night.status !== 'scheduled') return false;
    const next: GameNight = { ...night, startsAt: this.now() + startsInMs, remindedAt: null, startAlertAt: null, updatedAt: this.now() };
    const saved = gameNightStore.put(next);
    this.arm(next);
    await saved;
    return true;
  }

  /** Tests: drop every timer and the clock skew. */
  resetForTests(deps: Partial<GameNightDeps> = {}): void {
    this.stop();
    this.skewMs = 0;
    this.deps = { ...defaultDeps(), ...deps };
  }

  /** Server time, for callers outside (the contacts route stamps nothing, but the ICS needs a DTSTAMP). */
  clock(): number {
    return this.now();
  }
}

export const gameNightService = new GameNightService();
export type { GameNightSettings };
