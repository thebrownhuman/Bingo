import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { serverUrl } from './server.config';
import { BotSpeed, HintsSetting, SeriesSetting, TurnSeconds } from './models';

/**
 * Game nights: schedule a game for later, invite people you know, answer
 * Yes / Maybe / No, and the host opens the room at the start time. The rules
 * and limits live on the server (server/src/gamenight); this file is the
 * client's types, REST calls and the small helpers the lobby card and the
 * dialogs share.
 */

export type GameNightRsvp = 'pending' | 'yes' | 'maybe' | 'no';
export type GameNightAnswer = 'yes' | 'maybe' | 'no';
export type GameNightStatus = 'scheduled' | 'open' | 'cancelled' | 'missed';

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

export const DEFAULT_NIGHT_SETTINGS: Readonly<GameNightSettings> = {
  boardSize: 5,
  speed: false,
  blind: false,
  teams: false,
  series: 'off',
  turnSeconds: 30,
  botSpeed: 'normal',
  hints: 'off',
};

/** `GET /api/gamenights` rows and `GET /api/gamenights/:id`. */
export interface GameNight {
  id: string;
  title: string;
  startsAt: number;
  status: GameNightStatus;
  hostId: string;
  hostName: string;
  isHost: boolean;
  you: GameNightRsvp | null;
  settings: GameNightSettings;
  invitees: { userId: string; name: string; rsvp: GameNightRsvp }[];
  counts: Record<GameNightRsvp, number>;
  roomCode: string | null;
  canOpen: boolean;
  canAnswer: boolean;
  openUntil: number;
  serverNow: number;
}

export interface GameNightContact {
  id: string;
  displayName: string;
}

/** The server's limits, mirrored for the form (the server is the one that enforces them). */
export const NIGHT_LIMITS = {
  titleMax: 60,
  maxInvitees: 20,
  maxUpcoming: 5,
  minLeadMinutes: 15,
  maxLeadDays: 30,
} as const;

/** What the form sends to create or edit a night (an edit sends only what changed). */
export interface GameNightInput {
  title?: string;
  startsAt?: number;
  settings?: Partial<GameNightSettings>;
  invitees?: string[];
}

/** `gamenight:changed`: a night the viewer is part of changed; `message` is empty for a quiet refresh. */
export interface GameNightEvent {
  id: string;
  kind: 'invited' | 'updated' | 'cancelled' | 'rsvp' | 'reminder' | 'start' | 'missed' | 'opened';
  message: string;
  serverNow: number;
}

/** Narrows an unchecked socket payload; anything unexpected is dropped. */
export function toGameNightEvent(payload: unknown): GameNightEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  if (typeof p['id'] !== 'string' || typeof p['kind'] !== 'string' || typeof p['message'] !== 'string') return null;
  return { id: p['id'], kind: p['kind'] as GameNightEvent['kind'], message: p['message'], serverNow: Number(p['serverNow']) || Date.now() };
}

@Injectable({ providedIn: 'root' })
export class GameNightService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  private headers(): HttpHeaders {
    const token = this.auth.token;
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  private url(path = ''): string {
    return `${serverUrl()}/api/gamenights${path}`;
  }

  list(): Promise<{ nights: GameNight[]; serverNow: number }> {
    return firstValueFrom(this.http.get<{ nights: GameNight[]; serverNow: number }>(this.url(), { headers: this.headers() }));
  }

  get(id: string): Promise<GameNight> {
    return firstValueFrom(this.http.get<{ night: GameNight }>(this.url(`/${encodeURIComponent(id)}`), { headers: this.headers() })).then((r) => r.night);
  }

  contacts(): Promise<GameNightContact[]> {
    return firstValueFrom(this.http.get<{ contacts: GameNightContact[] }>(this.url('/contacts'), { headers: this.headers() })).then((r) => r.contacts);
  }

  create(input: GameNightInput): Promise<GameNight> {
    return firstValueFrom(this.http.post<{ night: GameNight }>(this.url(), input, { headers: this.headers() })).then((r) => r.night);
  }

  edit(id: string, input: GameNightInput): Promise<GameNight> {
    return firstValueFrom(this.http.patch<{ night: GameNight }>(this.url(`/${encodeURIComponent(id)}`), input, { headers: this.headers() })).then((r) => r.night);
  }

  cancel(id: string): Promise<GameNight> {
    return firstValueFrom(this.http.post<{ night: GameNight }>(this.url(`/${encodeURIComponent(id)}/cancel`), {}, { headers: this.headers() })).then((r) => r.night);
  }

  rsvp(id: string, answer: GameNightAnswer): Promise<GameNight> {
    return firstValueFrom(this.http.post<{ night: GameNight }>(this.url(`/${encodeURIComponent(id)}/rsvp`), { answer }, { headers: this.headers() })).then((r) => r.night);
  }
}

/** The server's message from a failed request, or `fallback`. */
export function nightErrorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (err instanceof HttpErrorResponse) {
    const body = err.error as { error?: { message?: unknown } } | null;
    const message = body?.error?.message;
    if (typeof message === 'string' && message) return message;
    if (err.status === 0) return 'Not connected to the server. Try again in a moment.';
  }
  return fallback;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** An epoch ms as the value of `<input type="datetime-local">`, in the viewer's own time zone. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The epoch ms for a `datetime-local` value read in the viewer's time zone; null when empty or invalid. */
export function fromLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi, 0, 0);
  // new Date() rolls 31 Feb over to March; a changed month means the date didn't exist.
  if (date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** "Fri 18 Dec, 21:00" in the viewer's time zone. */
export function whenLabel(ms: number, locale?: string): string {
  return new Date(ms).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * How long until the start, once it is close: "in 2d 3h", "in 3h 05m",
 * "in 12m 09s", "now". Blank for a start more than 3 days away (the date says it).
 */
export function nightCountdown(msLeft: number): string {
  if (msLeft <= 0) return 'now';
  const total = Math.floor(msLeft / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 3) return '';
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${pad(m)}m`;
  if (m > 0) return `in ${m}m ${pad(s)}s`;
  return `in ${s}s`;
}

export const RSVP_LABELS: Readonly<Record<GameNightRsvp, string>> = { pending: 'No answer yet', yes: 'Yes', maybe: 'Maybe', no: 'No' };

/** One line of the room settings: "5×5 · Blind · Teams · 30 s turns". */
export function nightSettingsLine(s: GameNightSettings): string {
  const parts: string[] = [`${s.boardSize}×${s.boardSize}`];
  if (s.speed) parts.push('Speed');
  if (s.blind) parts.push('Blind');
  if (s.teams) parts.push('Teams');
  if (s.series !== 'off') parts.push(s.series === 'bo3' ? 'Best of 3' : 'Best of 5');
  if (!s.speed) parts.push(`${s.turnSeconds} s turns`);
  if (s.hints !== 'off') parts.push(s.hints === 'three' ? '3 hints' : 'Hints');
  return parts.join(' · ');
}

/** The people on the invite list who have answered each way, as "2 yes · 1 maybe · 1 no · 3 waiting". */
export function countsLine(counts: Record<GameNightRsvp, number>): string {
  const parts: string[] = [];
  if (counts.yes) parts.push(`${counts.yes} yes`);
  if (counts.maybe) parts.push(`${counts.maybe} maybe`);
  if (counts.no) parts.push(`${counts.no} no`);
  if (counts.pending) parts.push(`${counts.pending} waiting`);
  return parts.join(' · ') || 'No one invited';
}
