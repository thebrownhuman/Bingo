import { Server } from 'socket.io';
import { partyStore } from '../party/party.store';
import { AckFn } from '../session/session.guard';
import { TokenBucket } from './rateLimiter';

/**
 * Quick emoji reactions in a room. There is no text chat on purpose (nothing
 * to moderate), so a reaction is only an id from this fixed set; the client
 * maps it to its emoji. Nothing is stored: not in the room, its snapshot or
 * anyone's history.
 *
 *   emit `party:react` `{ roomCode, emoji }`  ack (optional) `{ ok: true }` | `{ ok: false, error }`
 *   room hears `party:reaction` `{ roomCode, userId, displayName, emoji, at }` (the sender too)
 *
 * Who may react: a person seated in the room (account or guest) who hasn't
 * quit or been kicked, in setup, in game and on the results screen. Bots
 * never react. Each player gets REACTION_BURST in a row, then one per
 * REACTION_REFILL_MS; over that the reaction is dropped with a soft error.
 */
export const REACTION_IDS = ['clap', 'laugh', 'wow', 'fire', 'party', 'cry'] as const;
export type ReactionId = (typeof REACTION_IDS)[number];

export const REACTION_BURST = 3;
export const REACTION_REFILL_MS = 1_000;

export const REACTION_UNKNOWN_ERROR = 'Unknown reaction.';
export const REACTION_SEAT_ERROR = 'Only players in this room can react.';
export const REACTION_RATE_ERROR = 'Too many reactions. Wait a moment.';

/** Payload of `party:reaction`, shared with the client. */
export interface PartyReactionEvent {
  roomCode: string;
  userId: string;
  displayName: string;
  emoji: ReactionId;
  /** Server epoch ms. */
  at: number;
}

export function isReactionId(value: unknown): value is ReactionId {
  return typeof value === 'string' && (REACTION_IDS as readonly string[]).includes(value);
}

/** Buckets idle this long are full again, so they can be forgotten. */
const IDLE_FORGET_MS = REACTION_BURST * REACTION_REFILL_MS;
/** Sweep idle buckets once the map holds this many players. */
const SWEEP_AT = 500;

/** Per-player token buckets, keyed by user id so a reconnect doesn't refill them. */
export class ReactionLimiter {
  private readonly buckets = new Map<string, { bucket: TokenBucket; lastAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  tryTake(userId: string): boolean {
    const at = this.now();
    let entry = this.buckets.get(userId);
    if (!entry) {
      if (this.buckets.size >= SWEEP_AT) this.sweep(at);
      entry = { bucket: new TokenBucket(REACTION_BURST, 1_000 / REACTION_REFILL_MS, this.now), lastAt: at };
      this.buckets.set(userId, entry);
    }
    entry.lastAt = at;
    return entry.bucket.tryTake();
  }

  get size(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }

  private sweep(at: number): void {
    for (const [userId, entry] of this.buckets) {
      if (at - entry.lastAt >= IDLE_FORGET_MS) this.buckets.delete(userId);
    }
  }
}

export const reactionLimiter = new ReactionLimiter();

export interface ReactionContext {
  io: Server;
  /** The connection's `onActiveSession`: active-session check, payload sanitising, per-socket event limit. */
  onActiveSession: (event: string, handler: (payload: any, ack: AckFn) => void) => void;
  userId: string;
  /** False for a guest whose pass names another room. */
  mayUseRoom: (roomCode: unknown) => boolean;
  /** socket.io room name for a room code. */
  roomOf: (roomCode: string) => string;
  /** Also told of every reaction sent (TV screens show them). */
  onReaction?: (event: PartyReactionEvent) => void;
}

/** Wires `party:react` for one connection. */
export function registerReactionHandlers({ io, onActiveSession, userId, mayUseRoom, roomOf, onReaction }: ReactionContext): void {
  onActiveSession('party:react', (payload: { roomCode?: unknown; emoji?: unknown }, ack) => {
    if (!isReactionId(payload.emoji)) {
      ack({ ok: false, error: REACTION_UNKNOWN_ERROR });
      return;
    }
    const party = partyStore.get(payload.roomCode);
    const seat = party?.players.get(userId);
    if (!party || !seat || seat.quit || seat.bot || !mayUseRoom(party.roomCode)) {
      ack({ ok: false, error: REACTION_SEAT_ERROR });
      return;
    }
    if (!reactionLimiter.tryTake(userId)) {
      ack({ ok: false, error: REACTION_RATE_ERROR });
      return;
    }
    const event: PartyReactionEvent = {
      roomCode: party.roomCode,
      userId,
      displayName: seat.displayName,
      emoji: payload.emoji,
      at: Date.now(),
    };
    io.to(roomOf(party.roomCode)).emit('party:reaction', event);
    onReaction?.(event);
    ack({ ok: true });
  });
}
