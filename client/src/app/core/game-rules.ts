import { BotSpeed, BoardSize, CallRecord, PublicPartyState, PublicPlayer, RoomSettings, SPEED_TURN_SECONDS } from './models';

/**
 * Pure helpers for the game screens, kept framework-free so they can be
 * unit tested without a socket or an injector. The server is the source of
 * truth; these only read what it sends (see the contract on
 * `PublicPartyState` in server/src/types.ts).
 */

/** The default board: 5x5, numbers 1-25, 5 lines to win. A room may pick 6x6 instead (see `boardSizeOf`). */
export const BOARD_SIZE = 5;
export const LINES_TO_WIN = 5;
export const LETTERS = ['B', 'I', 'N', 'G', 'O'] as const;
/** One letter per line to win: BINGO on 5x5, BINGO! on 6x6. */
const LETTERS_6 = ['B', 'I', 'N', 'G', 'O', '!'] as const;

/** The room's board size: 6 only when the host picked 6x6 (older servers never send one). */
export function boardSizeOf(settings: Pick<RoomSettings, 'boardSize'> | null | undefined): BoardSize {
  return settings?.boardSize === 6 ? 6 : 5;
}

/** Whether the room is a Speed room (older servers never say so). */
export function isSpeed(settings: Pick<RoomSettings, 'speed'> | null | undefined): boolean {
  return settings?.speed === true;
}

/** The turn limit in force: 10 s in a Speed room, otherwise the host's pick (30 when none is sent). */
export function turnSecondsOf(settings: Pick<RoomSettings, 'speed' | 'turnSeconds'> | null | undefined): number {
  return isSpeed(settings) ? SPEED_TURN_SECONDS : (settings?.turnSeconds ?? 30);
}

/** The bot pace in force: fast in a Speed room, otherwise the host's pick. */
export function botSpeedOf(settings: Pick<RoomSettings, 'speed' | 'botSpeed'> | null | undefined): BotSpeed {
  return isSpeed(settings) ? 'fast' : (settings?.botSpeed ?? 'normal');
}

/** The size a board of this many cells has: 36 cells is 6x6, anything else 5x5. */
export function boardSizeOfLayout(layout: readonly unknown[]): BoardSize {
  return layout.length === 36 ? 6 : 5;
}

/** Lines needed to win on a board of this size: one per row of the board. */
export function linesToWinFor(size: BoardSize): number {
  return size;
}

/** The letters lit one per completed line. */
export function lettersFor(size: BoardSize): readonly string[] {
  return size === 6 ? LETTERS_6 : LETTERS;
}

/** Cell indexes by row, for laying out a board of this size. */
export function boardRows(size: BoardSize): number[][] {
  return Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => r * size + c));
}

/**
 * - `connected`: playing normally.
 * - `dropped`: lost the connection, still inside the 30s grace.
 * - `away`: grace ran out mid-game; still playing, turns auto-called.
 */
export type Presence = 'connected' | 'dropped' | 'away';

export function presenceOf(player: Pick<PublicPlayer, 'connected' | 'away'>): Presence {
  if (player.away) return 'away';
  return player.connected ? 'connected' : 'dropped';
}

/** In progress with no turn timer: nobody (non-quit) is connected, so the server paused the game. */
export function isPaused(state: Pick<PublicPartyState, 'status' | 'turnEndsAt'>): boolean {
  return state.status === 'in_progress' && state.turnEndsAt === null;
}

/**
 * Calls that arrived since `previous`, when `next` carries on the same game
 * (previous is a prefix of next). Anything else (first state seen, a reset
 * by restart or End game, a missed reset) gives nothing, so a reload or a
 * resume never replays old calls as fresh news.
 */
export function newCalls(previous: readonly CallRecord[] | null, next: readonly CallRecord[]): CallRecord[] {
  if (!previous || next.length <= previous.length) return [];
  for (let i = 0; i < previous.length; i++) {
    if (previous[i].number !== next[i].number || previous[i].at !== next[i].at) return [];
  }
  return next.slice(previous.length);
}

/** One completed line on the board, as cell indexes in order. */
export interface BoardLine {
  cells: number[];
  /** End points in board units (0..size), for drawing the strike. */
  from: [number, number];
  to: [number, number];
}

const LINES_BY_SIZE = new Map<number, BoardLine[]>();

/** All lines of a board (12 on 5×5, 14 on 6×6): rows, columns, then both diagonals. Shared: don't mutate. */
export function allLines(size: number = BOARD_SIZE): BoardLine[] {
  const cached = LINES_BY_SIZE.get(size);
  if (cached) return cached;
  const lines: BoardLine[] = [];
  const range = Array.from({ length: size }, (_, i) => i);
  const inset = 0.2;
  for (const r of range) {
    lines.push({ cells: range.map((c) => r * size + c), from: [inset, r + 0.5], to: [size - inset, r + 0.5] });
  }
  for (const c of range) {
    lines.push({ cells: range.map((r) => r * size + c), from: [c + 0.5, inset], to: [c + 0.5, size - inset] });
  }
  lines.push({ cells: range.map((i) => i * size + i), from: [inset, inset], to: [size - inset, size - inset] });
  lines.push({ cells: range.map((i) => i * size + (size - 1 - i)), from: [size - inset, inset], to: [inset, size - inset] });
  LINES_BY_SIZE.set(size, lines);
  return lines;
}

/** Lines whose every number has been called. Drawn as strikes; the server's `linesCompleted` stays the score. */
export function completedLines(layout: readonly (number | null)[], called: readonly number[]): BoardLine[] {
  if (layout.length !== 25 && layout.length !== 36) return [];
  const calledSet = new Set(called);
  return allLines(boardSizeOfLayout(layout)).filter((line) =>
    line.cells.every((i) => {
      const n = layout[i];
      return n !== null && n !== undefined && calledSet.has(n);
    }),
  );
}

