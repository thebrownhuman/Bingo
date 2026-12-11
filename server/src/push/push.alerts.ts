import { PartyState, PlayerState } from '../types';
import { PushAlert } from './push.service';

/**
 * Decides which game events become push alerts, and for whom. Opt-in per
 * device (only accounts that subscribed have anywhere to send to), and only
 * for players who aren't looking: no connected socket, or the page reported
 * hidden.
 *
 *  - "Your turn": once per turn, to the player up, if they aren't looking
 *    when the turn starts or stop looking during it. Not for away players,
 *    whose turns are auto-called within a couple of seconds.
 *  - "Game started": to every seated player not looking when the host starts.
 *  - "<name> joined as a guest": to the host, when a guest takes a seat.
 *
 * Bots and guests never get alerts (no account). Every alert for a room
 * shares one tag, so a newer one replaces the older on the device.
 */

export interface PushAlertsDeps {
  /** Queues an alert to every device of the account; never throws. */
  send(userId: string, alert: PushAlert): void;
  /** Whether the account has a connected, visible page right now. */
  isLooking(userId: string): boolean;
}

/** How long a push service may hold each kind of alert for an offline phone. */
export const TURN_ALERT_TTL_S = 60;
export const START_ALERT_TTL_S = 300;
export const GUEST_ALERT_TTL_S = 300;

interface RoomMemory {
  status: PartyState['status'];
  /** Turn already handled (alerted, or seen while the player was looking and later rechecked). */
  alertedTurn: string | null;
}

/** Bot and guest seats have no account to alert. */
export function canReceiveAlerts(player: PlayerState | undefined): player is PlayerState {
  return !!player && !player.bot && !player.guest && !player.userId.startsWith('bot-') && !player.userId.startsWith('guest-');
}

export function roomUrl(roomCode: string): string {
  return `/bingo/room/${encodeURIComponent(roomCode)}`;
}

export function roomTag(roomCode: string): string {
  return `bingo-room-${roomCode}`;
}

/** Identifies one turn: the number of calls so far plus whose turn it is. */
function turnKey(party: PartyState): string | null {
  if (party.status !== 'in_progress' || party.turnOrder.length === 0) return null;
  const userId = party.turnOrder[party.currentTurnIndex];
  return userId ? `${party.calls.length}:${userId}` : null;
}

export class PushAlerts {
  private readonly rooms = new Map<string, RoomMemory>();

  constructor(private readonly deps: PushAlertsDeps) {}

  /** Call after every change to a room (the engine's state-change hook). */
  onStateChange(party: PartyState): void {
    const memory = this.rooms.get(party.roomCode);
    const justStarted = !!memory && memory.status !== 'in_progress' && party.status === 'in_progress';
    const next: RoomMemory = { status: party.status, alertedTurn: memory?.alertedTurn ?? null };
    if (justStarted) next.alertedTurn = null;
    this.rooms.set(party.roomCode, next);

    if (justStarted) this.alertGameStarted(party, next);
    this.checkTurn(party);
  }

  /** Call when one of the account's pages goes hidden (or its socket drops). */
  onStoppedLooking(party: PartyState | undefined, userId: string): void {
    if (!party || party.turnOrder[party.currentTurnIndex] !== userId) return;
    this.checkTurn(party);
  }

  /** Call after a guest takes a seat in `party`. */
  onGuestJoined(party: PartyState, guestName: string): void {
    const host = party.players.get(party.adminUserId);
    if (!canReceiveAlerts(host) || this.deps.isLooking(host.userId)) return;
    this.deps.send(host.userId, {
      title: 'Bingo Party',
      body: `${guestName} joined room ${party.roomCode} as a guest`,
      tag: roomTag(party.roomCode),
      url: roomUrl(party.roomCode),
      ttl: GUEST_ALERT_TTL_S,
    });
  }

  /** Call when a room is gone. */
  forget(roomCode: string): void {
    this.rooms.delete(roomCode);
  }

  private alertGameStarted(party: PartyState, memory: RoomMemory): void {
    const firstUp = party.turnOrder[party.currentTurnIndex];
    for (const player of party.players.values()) {
      if (!canReceiveAlerts(player) || player.quit) continue;
      if (this.deps.isLooking(player.userId)) continue;
      const yourTurn = player.userId === firstUp && !player.away;
      // The first player's "game started" already says it's their turn.
      if (yourTurn) memory.alertedTurn = turnKey(party);
      this.deps.send(player.userId, {
        title: 'Game started',
        body: yourTurn ? `Room ${party.roomCode}: you're up first!` : `Room ${party.roomCode}: the game has begun.`,
        tag: roomTag(party.roomCode),
        url: roomUrl(party.roomCode),
        ttl: START_ALERT_TTL_S,
      });
    }
  }

  private checkTurn(party: PartyState): void {
    const key = turnKey(party);
    if (!key) return;
    const memory = this.rooms.get(party.roomCode);
    if (!memory || memory.alertedTurn === key) return;
    const player = party.players.get(party.turnOrder[party.currentTurnIndex]);
    if (!canReceiveAlerts(player) || player.quit || player.away) return;
    if (this.deps.isLooking(player.userId)) return;
    memory.alertedTurn = key;
    this.deps.send(player.userId, {
      title: 'Your turn',
      body: `Room ${party.roomCode}: pick a number before the timer runs out.`,
      tag: roomTag(party.roomCode),
      url: roomUrl(party.roomCode),
      ttl: TURN_ALERT_TTL_S,
    });
  }
}
