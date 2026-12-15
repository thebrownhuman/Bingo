import type { BotSpeed, HintsSetting, SeriesSetting, TurnSeconds } from '../types';

/**
 * Game nights: a signed-in player schedules a game for later, invites people
 * they know, the invitees answer, everyone gets reminders, and at the start
 * time the host opens the room. See gamenight.service.ts.
 */

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

/** The start must be at least this far ahead when scheduling or moving a game night... */
export const MIN_LEAD_MS = 15 * MINUTE_MS;
/** ...and at most this far. */
export const MAX_LEAD_MS = 30 * DAY_MS;
/** Upcoming (not yet started) game nights one host may have at once. */
export const MAX_UPCOMING_PER_HOST = 5;
/** People one game night may invite. */
export const MAX_INVITEES = 20;
export const TITLE_MAX = 60;
/** Reminder to Yes and Maybe this long before the start. */
export const REMIND_BEFORE_MS = 15 * MINUTE_MS;
/** The host may open the room from the start time until this long after; then the night is called off. */
export const START_WINDOW_MS = 15 * MINUTE_MS;
/** A reminder that fires later than this after it was due (a sleeping laptop, a stalled loop) is dropped, not sent stale. */
export const STALE_GRACE_MS = 2 * MINUTE_MS;
/** Cancelled, missed and opened game nights are forgotten this long after they ended. */
export const PRUNE_AFTER_MS = 3 * DAY_MS;
/** Cancelled and missed nights stay in the lobby this long, so everyone sees what happened. */
export const ENDED_VISIBLE_MS = DAY_MS;

export type Rsvp = 'pending' | 'yes' | 'maybe' | 'no';
export const RSVP_ANSWERS = ['yes', 'maybe', 'no'] as const;
export type RsvpAnswer = (typeof RSVP_ANSWERS)[number];

/**
 * - scheduled: waiting for the start (and, after it, for the host to open the room);
 * - open: the host opened the room;
 * - cancelled: the host called it off;
 * - missed: the host didn't open it within the start window.
 */
export type GameNightStatus = 'scheduled' | 'open' | 'cancelled' | 'missed';

/** The room settings a game night saves, all explicit: what the room is created with. */
export interface GameNightSettings {
  boardSize: 5 | 6;
  speed: boolean;
  blind: boolean;
  teams: boolean;
  series: SeriesSetting;
  turnSeconds: TurnSeconds;
  botSpeed: BotSpeed;
  hints: HintsSetting;
}

export const DEFAULT_GAME_NIGHT_SETTINGS: Readonly<GameNightSettings> = {
  boardSize: 5,
  speed: false,
  blind: false,
  teams: false,
  series: 'off',
  turnSeconds: 30,
  botSpeed: 'normal',
  hints: 'off',
};

export interface Invitee {
  userId: string;
  /** Display name when invited; views prefer the account's current one. */
  name: string;
  rsvp: Rsvp;
  invitedAt: number;
  answeredAt: number | null;
}

/** One game night as stored. */
export interface GameNight {
  id: string;
  hostId: string;
  hostName: string;
  title: string;
  /** Epoch ms (UTC). */
  startsAt: number;
  settings: GameNightSettings;
  invitees: Invitee[];
  status: GameNightStatus;
  createdAt: number;
  updatedAt: number;
  /** When the 15-minute reminder went out (or was skipped), null until then. */
  remindedAt: number | null;
  /** When the "starting now" alert went out (or was skipped), null until then. */
  startAlertAt: number | null;
  roomCode: string | null;
  openedAt: number | null;
  /** When it was cancelled, missed or opened: the clock for pruning. */
  endedAt: number | null;
}

/** What a viewer (the host or an invitee) gets back for a game night. */
export interface GameNightView {
  id: string;
  title: string;
  startsAt: number;
  status: GameNightStatus;
  hostId: string;
  hostName: string;
  isHost: boolean;
  /** The viewer's own answer; null for the host. */
  you: Rsvp | null;
  settings: GameNightSettings;
  invitees: { userId: string; name: string; rsvp: Rsvp }[];
  counts: Record<Rsvp, number>;
  /** The room, once opened. */
  roomCode: string | null;
  /** The host can open the room now. */
  canOpen: boolean;
  /** The viewer can still change their answer. */
  canAnswer: boolean;
  /** Epoch ms the host's window to open the room closes. */
  openUntil: number;
  /** Server epoch ms when this was built: clients count down from it whatever their own clock says. */
  serverNow: number;
}

/** A person the host may invite. */
export interface Contact {
  id: string;
  displayName: string;
}

/** An in-app event for the lobby: `gamenight:changed`. */
export type GameNightEventKind = 'invited' | 'updated' | 'cancelled' | 'rsvp' | 'reminder' | 'start' | 'missed' | 'opened';

export interface GameNightEvent {
  id: string;
  kind: GameNightEventKind;
  /** A line for a toast. Empty when the lobby should refresh without saying anything. */
  message: string;
  serverNow: number;
}

export class GameNightError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export const NOT_FOUND_ERROR = 'No such game night.';
