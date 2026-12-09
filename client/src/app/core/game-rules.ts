import { CallRecord, PublicPartyState, PublicPlayer } from './models';

/**
 * Pure helpers for the game screens, kept framework-free so they can be
 * unit tested without a socket or an injector. The server is the source of
 * truth; these only read what it sends (see the contract on
 * `PublicPartyState` in server/src/types.ts).
 */

export const BOARD_SIZE = 5;
export const LINES_TO_WIN = 5;
export const LETTERS = ['B', 'I', 'N', 'G', 'O'] as const;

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
  /** End points in board units (0..5), for drawing the strike. */
  from: [number, number];
  to: [number, number];
}

/** All 12 lines of a 5×5 board: rows, columns, then both diagonals. */
export function allLines(size = BOARD_SIZE): BoardLine[] {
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
  return lines;
}

/** Lines whose every number has been called. Drawn as strikes; the server's `linesCompleted` stays the score. */
export function completedLines(layout: readonly (number | null)[], called: readonly number[]): BoardLine[] {
  if (layout.length !== BOARD_SIZE * BOARD_SIZE) return [];
  const calledSet = new Set(called);
  return allLines().filter((line) =>
    line.cells.every((i) => {
      const n = layout[i];
      return n !== null && n !== undefined && calledSet.has(n);
    }),
  );
}

