import { CallRecord, PartyStatus, RoomSettings, TeamId } from './models';
import { boardSizeOf } from './game-rules';
import { goalOf, patternOf } from './patterns';
import { ReactionId } from './reactions';

/**
 * TV mode, shared by the TV page and the host's "Show on TV" dialog. Keep in
 * step with server/src/tv/ (alphabet, length, event shapes).
 */

/** Characters of a TV pairing code: no 0/O, 1/I/L look-alikes. */
export const TV_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const TV_CODE_LENGTH = 8;
/** Socket.IO namespace a TV connects to (read only, no account). */
export const TV_NAMESPACE = '/tv';

/** One seat as a TV sees it: no board, no God mode. */
export interface TvPlayer {
  userId: string;
  displayName: string;
  ready: boolean;
  connected: boolean;
  away: boolean;
  /** Null while a Blind game runs: the TV shows nobody's count until the end. */
  linesCompleted: number | null;
  quit: boolean;
  guest: boolean;
  bot: { level: string } | null;
  /** Teams mode: Red or Blue. Null outside teams; missing from older servers. */
  team?: TeamId | null;
}

/** `tv:state`: the room as a TV shows it. */
export interface TvState {
  roomCode: string;
  adminUserId: string;
  status: PartyStatus;
  maxPlayers: number;
  settings: RoomSettings;
  players: TvPlayer[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  calls: CallRecord[];
  winnerUserIds: string[];
  turnEndsAt: number | null;
  practice: boolean;
  hostLeft: boolean;
  autoStartAt: number | null;
  autoStartHeld: boolean;
  serverNow: number;
  /** Teams mode is on. Missing from older servers. */
  teams?: boolean;
  /** Who completed the winning lines (5, or 6 on 6x6) (in teams the winners are their whole teams). Missing from older servers. */
  finisherUserIds?: string[];
}

export type TvEndReason = 'unpaired' | 'closed' | 'expired';

export interface TvReaction {
  id: number;
  userId: string;
  displayName: string;
  emoji: ReactionId;
}

/** A typed or scanned TV code, upper-cased without spaces or dashes; null if it can't be one. */
export function normalizeTvCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== TV_CODE_LENGTH) return null;
  for (const ch of code) if (!TV_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** "ABCD EFGH": easier to read across a room and to type. */
export function formatTvCode(code: string): string {
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

/** What the TV's QR holds: this app's `<base>tv/pair/CODE`, so a phone camera opens the app too. */
export function tvPairLink(baseUri: string, code: string): string {
  return new URL(`tv/pair/${encodeURIComponent(code)}`, baseUri).toString();
}

/**
 * The TV code in a scanned QR, or null: a bare code, or this app's own pair
 * link (same origin, path `<base>tv/pair/CODE`). Nothing else, so a scan
 * can never send the host anywhere.
 */
export function parseTvScan(raw: string | null | undefined, baseUri: string): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  const bare = normalizeTvCode(raw);
  if (bare) return bare;
  let url: URL;
  let base: URL;
  try {
    url = new URL(raw.trim());
    base = new URL(baseUri);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  const prefix = new URL('tv/pair/', base).pathname;
  if (!url.pathname.startsWith(prefix)) return null;
  return normalizeTvCode(decodeURIComponent(url.pathname.slice(prefix.length).replace(/\/$/, '')));
}

/** Lines a player needs for BINGO on a 5x5 board. */
export const TV_LINES_TO_WIN = 5;

/** What a player's count must reach for BINGO in this room: 5 lines, 6 on a 6x6 board, or a pattern's cells. */
export function tvLinesToWin(state: Pick<TvState, 'settings'>): number {
  return goalOf(boardSizeOf(state.settings), patternOf(state.settings));
}

/** One line from BINGO, in a game still being played. */
export function oneLineAway(state: TvState, p: TvPlayer): boolean {
  return state.status === 'in_progress' && !p.quit && p.linesCompleted === tvLinesToWin(state) - 1;
}
