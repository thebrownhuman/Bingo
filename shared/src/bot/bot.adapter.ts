/**
 * The seam between a bot and a game. A `BotSeat` is one player's seat in one
 * room, seen and driven only through what a real client could see and do.
 * The in-process implementation (bot.inprocess.ts) calls `gameEngine`
 * directly; a socket.io implementation could map the same methods onto
 * `party:join`, `board:set`, `player:ready`, `board:unready`, `number:call` and the
 * `party:state` broadcast, with no change to the agent. Every action returns
 * a Promise for that reason, even though the in-process one is synchronous.
 */
import type { PublicPartyState } from '../types';

/**
 * Exactly what a player's own socket receives: the shape returned by
 * `gameEngine.toPublicState(party, userId)`. This is the only thing a seat
 * ever hands a bot. It holds the seat's own board (`yourLayout`) and only
 * public fields for everyone else; there is no field for another player's
 * board.
 */
export type BotPublicState = PublicPartyState & { yourLayout: (number | null)[] };

export interface BotSeat {
  readonly roomCode: string;
  readonly userId: string;
  join(displayName: string): Promise<void>;
  setLayout(layout: number[]): Promise<void>;
  ready(): Promise<void>;
  /** Back out of ready, to change the board before the game starts. */
  unready(): Promise<void>;
  /** Host only: start the game. Bots never host; scripted demo humans do. */
  start(): Promise<void>;
  call(n: number): Promise<void>;
  leave(): Promise<void>;
  /** The room as this seat's player sees it, or null once the room is gone or the seat was removed from it. */
  snapshot(): BotPublicState | null;
  /** Called after anything changes in the room. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: BotPublicState | null) => void): () => void;
}
