/**
 * Quick emoji reactions. The wire carries only one of these ids (there is no
 * free text, on purpose); the server refuses anything else. Keep the ids in
 * step with server/src/socket/reactions.ts.
 */
export const REACTIONS = [
  { id: 'clap', glyph: '👏', label: 'Clap' },
  { id: 'laugh', glyph: '😂', label: 'Laugh' },
  { id: 'wow', glyph: '😮', label: 'Wow' },
  { id: 'fire', glyph: '🔥', label: 'Fire' },
  { id: 'party', glyph: '🎉', label: 'Party' },
  { id: 'cry', glyph: '😭', label: 'Cry' },
] as const;

export type ReactionId = (typeof REACTIONS)[number]['id'];

/** Same limit as the server: a burst of 3, then one a second. */
export const REACTION_BURST = 3;
export const REACTION_REFILL_MS = 1_000;

/** A reaction someone in the room on screen sent (`party:reaction`). */
export interface PartyReaction {
  roomCode: string;
  userId: string;
  displayName: string;
  emoji: ReactionId;
  /** Server epoch ms. */
  at: number;
}

export function isReactionId(value: unknown): value is ReactionId {
  return REACTIONS.some((r) => r.id === value);
}

/** A checked `party:reaction` payload, or null for junk. Room code upper-cased. */
export function toReaction(raw: unknown): PartyReaction | null {
  const r = raw as Partial<PartyReaction> | null | undefined;
  if (typeof r?.roomCode !== 'string' || typeof r.userId !== 'string' || typeof r.displayName !== 'string') return null;
  if (!isReactionId(r.emoji)) return null;
  return { roomCode: r.roomCode.toUpperCase(), userId: r.userId, displayName: r.displayName, emoji: r.emoji, at: typeof r.at === 'number' ? r.at : Date.now() };
}

export function reactionGlyph(id: ReactionId): string {
  return REACTIONS.find((r) => r.id === id)!.glyph;
}

/**
 * Client copy of the server's per-player bucket, so a tap the server would
 * drop isn't shown as sent.
 */
export class ReactionThrottle {
  private tokens = REACTION_BURST;
  private last: number;

  constructor(private readonly now: () => number = Date.now) {
    this.last = now();
  }

  tryTake(): boolean {
    const t = this.now();
    this.tokens = Math.min(REACTION_BURST, this.tokens + Math.max(0, t - this.last) / REACTION_REFILL_MS);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
