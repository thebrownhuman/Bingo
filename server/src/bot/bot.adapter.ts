/**
 * The seam between a bot and a game. A `BotSeat` is one player's seat in one
 * room, seen and driven only through what a real client could see and do.
 * The in-process implementation (bot.inprocess.ts) calls `gameEngine`
 * directly; a socket.io implementation could map the same methods onto
 * `party:join`, `board:set`, `player:ready`, `number:call` and the
 * `party:state` broadcast, with no change to the agent. Every action returns
 * a Promise for that reason, even though the in-process one is synchronous.
 */
import { CallEntry } from './bot.strategy';

export type SeatStatus = 'setup' | 'in_progress' | 'finished' | 'closed';

/** What a player in the seat can see. Never another player's layout. */
export interface SeatSnapshot {
  roomCode: string;
  selfId: string;
  /** 'closed': the room is gone, or this seat was removed from it. */
  status: SeatStatus;
  adminUserId: string | null;
  turnUserId: string | null;
  /** The seat's own layout, or null while it isn't fully arranged. */
  layout: number[] | null;
  ready: boolean;
  calledNumbers: number[];
  calls: CallEntry[];
  /** Everyone else in the room, with public info only. */
  opponents: { userId: string; linesCompleted: number; quit: boolean; ready: boolean }[];
  winnerUserIds: string[];
}

export interface BotSeat {
  readonly roomCode: string;
  readonly userId: string;
  join(displayName: string): Promise<void>;
  setLayout(layout: number[]): Promise<void>;
  ready(): Promise<void>;
  /** Host only: start the game. Bots never host; scripted demo humans do. */
  start(): Promise<void>;
  call(n: number): Promise<void>;
  leave(): Promise<void>;
  snapshot(): SeatSnapshot;
  /** Called after anything changes in the room. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: SeatSnapshot) => void): () => void;
}
