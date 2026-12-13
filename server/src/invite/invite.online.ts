import type { PublicAvatar } from '../types';
import { isPracticeGame } from '../game/game.engine';
import { isBotId } from '../bot/bot.identity';
import { isGuestId } from '../guest/guest.identity';
import { PushAlert } from '../push/push.service';
import { PartyState } from '../types';

/**
 * "Invite everyone online": the host of a room in setup asks every other
 * signed-in player who is online right now (and not busy in a game) to join.
 *
 *   emit `party:inviteOnline` `{ roomCode }`
 *   ack  `{ ok: true, invited }` | `{ ok: false, error, retryAfterMs? }`
 *   each invitee hears `invite:received` `{ roomCode, fromName, expiresAt }`
 *
 * The host only ever learns a count, never who was asked. An invitee whose
 * page is hidden also gets a push alert (if they turned alerts on). The
 * invite carries nothing but the room code: joining goes through the usual
 * join flow and its checks (room full, kicked, already started).
 */

/** How long an invite stays on the invitee's screen. */
export const INVITE_TTL_MS = 60_000;
/** How long a push service may hold the invite alert for an offline phone. */
export const INVITE_ALERT_TTL_S = 90;

export const INVITE_HOST_ONLY_ERROR = 'Only the host can invite players.';
export const INVITE_SETUP_ONLY_ERROR = 'Invites can only be sent before the game starts.';
export const INVITE_PRACTICE_ERROR = "Practice games can't invite other players.";
export const INVITE_FULL_ERROR = 'The room is full.';
export const INVITE_RATE_ERROR = 'You sent an invite a moment ago. Try again soon.';

/** Payload of `invite:received`, shared with the client. */
export interface InviteReceivedEvent {
  roomCode: string;
  /** The host's display name in the room. */
  fromName: string;
  /** The host's avatar, or null for the default look. */
  fromAvatar: PublicAvatar | null;
  /** Server epoch ms after which the invite is no longer shown. */
  expiresAt: number;
  /** Server epoch ms when sent: the client counts `expiresAt - serverNow` from arrival, whatever its own clock says. */
  serverNow: number;
}

/** Why `userId` may not invite people into `party` right now, or null when they may. */
export function inviteBlock(party: PartyState, userId: string): string | null {
  if (!userId || party.adminUserId !== userId) return INVITE_HOST_ONLY_ERROR;
  if (party.status !== 'setup') return INVITE_SETUP_ONLY_ERROR;
  if (isPracticeGame(party)) return INVITE_PRACTICE_ERROR;
  if (party.players.size >= party.maxPlayers) return INVITE_FULL_ERROR;
  return null;
}

/**
 * Who gets the invite, from every account with an active session: not the
 * sender, no guests or bots, nobody already seated in this room, and nobody
 * seated (not quit) in another room that is still in setup or in progress:
 * they could not join without leaving that seat first.
 */
export function pickInviteRecipients(onlineUserIds: Iterable<string>, party: PartyState, senderId: string, parties: Iterable<PartyState>): string[] {
  const busy = new Set<string>();
  for (const other of parties) {
    if (other.status !== 'in_progress' && other.status !== 'setup') continue;
    for (const player of other.players.values()) if (!player.quit) busy.add(player.userId);
  }
  const picked: string[] = [];
  for (const userId of onlineUserIds) {
    if (userId === senderId || isGuestId(userId) || isBotId(userId)) continue;
    if (party.players.has(userId) || busy.has(userId)) continue;
    picked.push(userId);
  }
  return picked;
}

/** In-app path an invite alert opens: the join link route. */
export function joinUrl(roomCode: string): string {
  return `/bingo/join/${encodeURIComponent(roomCode)}`;
}

export function inviteTag(roomCode: string): string {
  return `bingo-invite-${roomCode}`;
}

/** The push alert for an invitee who isn't looking at the app. */
export function inviteAlert(fromName: string, roomCode: string): PushAlert {
  return {
    title: 'Join a game?',
    body: `${fromName} invites you to room ${roomCode}`,
    tag: inviteTag(roomCode),
    url: joinUrl(roomCode),
    ttl: INVITE_ALERT_TTL_S,
  };
}

export interface InviteLimits {
  /** One invite per room per this long... */
  roomWindowMs: number;
  /** ...and at most `hostMax` invites per host per `hostWindowMs`. */
  hostMax: number;
  hostWindowMs: number;
}

export const DEFAULT_INVITE_LIMITS: Readonly<InviteLimits> = {
  roomWindowMs: 2 * 60_000,
  hostMax: 5,
  hostWindowMs: 30 * 60_000,
};

/**
 * In memory: one invite per room per window, and a sliding window per host.
 * Only invites that reached someone count (`record`), so a host who finds
 * nobody online can try again later without waiting.
 */
export class InviteLimiter {
  private readonly rooms = new Map<string, number>();
  private readonly hosts = new Map<string, number[]>();

  constructor(
    private readonly limits: InviteLimits = DEFAULT_INVITE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds until this host may invite into this room again; 0 when they may now. */
  retryAfterMs(roomKey: string, hostId: string): number {
    const at = this.now();
    this.sweep(at);
    const lastRoom = this.rooms.get(roomKey);
    const roomWait = lastRoom === undefined ? 0 : lastRoom + this.limits.roomWindowMs - at;
    const sent = this.hosts.get(hostId) ?? [];
    const hostWait = sent.length >= this.limits.hostMax ? sent[sent.length - this.limits.hostMax] + this.limits.hostWindowMs - at : 0;
    return Math.max(0, roomWait, hostWait);
  }

  record(roomKey: string, hostId: string): void {
    const at = this.now();
    this.rooms.set(roomKey, at);
    const sent = this.hosts.get(hostId) ?? [];
    sent.push(at);
    this.hosts.set(hostId, sent);
  }

  /** Forgets entries whose windows have passed, so the maps stay small. */
  private sweep(at: number): void {
    for (const [key, last] of this.rooms) if (last + this.limits.roomWindowMs <= at) this.rooms.delete(key);
    for (const [key, sent] of this.hosts) {
      const kept = sent.filter((t) => t + this.limits.hostWindowMs > at);
      if (kept.length) this.hosts.set(key, kept);
      else this.hosts.delete(key);
    }
  }
}
