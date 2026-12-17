import type { PublicAvatar } from './avatars';
/**
 * 'admin' can create/host parties and manage player accounts.
 * 'super_admin' can do everything 'admin' can, plus sees the in-game admin
 * view even when just playing in someone else's room, not just when hosting.
 */
export type Role = 'super_admin' | 'admin' | 'player';
export type PartyStatus = 'setup' | 'in_progress' | 'finished';

/** Seats per room (the server enforces these too). */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;

/** Practice bot strength. */
export type BotLevel = 'easy' | 'normal' | 'hard' | 'lethal';

/** Seconds a present player has to call before the server calls for them. */
export type TurnSeconds = 15 | 30 | 60 | 90;
export const TURN_SECONDS_OPTIONS: readonly TurnSeconds[] = [15, 30, 60, 90];
/** How long practice bots think before calling: relaxed is slower, fast is quicker. */
export type BotSpeed = 'relaxed' | 'normal' | 'fast';
export const BOT_SPEEDS: readonly BotSpeed[] = ['relaxed', 'normal', 'fast'];

/**
 * Fair hints: any player may ask on their own turn, from their own board and
 * what everyone can see. Off, 3 per game, or unlimited.
 */
export type HintsSetting = 'off' | 'three' | 'unlimited';
export const HINTS_SETTINGS: readonly HintsSetting[] = ['off', 'three', 'unlimited'];
export const HINTS_PER_GAME = 3;

/**
 * Board size: 5x5 (numbers 1-25, 5 lines win) or 6x6 (1-36, 6 lines win).
 * The host picks it in setup; everyone in the room plays the same size.
 */
export type BoardSize = 5 | 6;
export const BOARD_SIZES: readonly BoardSize[] = [5, 6];

/** Picked by the host in setup, locked once the game starts, kept for Play again. */
export interface RoomSettings {
  turnSeconds: TurnSeconds;
  botSpeed: BotSpeed;
  /** Missing from older servers: off. */
  hints?: HintsSetting;
  /** Left out for 5x5 (the default and every older room); 6 for a 6x6 board. */
  boardSize?: BoardSize;
  /**
   * true for a Speed room: 10 s turns and fast bots whatever `turnSeconds` and
   * `botSpeed` say (they keep the host's earlier picks for when Speed goes off).
   * Left out when off, and by older servers. Read the values in force with
   * `turnSecondsOf` / `botSpeedOf` (core/game-rules).
   */
  speed?: true;
  /**
   * Blind mode: while the game runs you see only your own line count (and
   * your teammates'); everyone's shows at the end. Left out when off.
   */
  blind?: true;
  /**
   * Patterns: the shape that wins (core/patterns.ts). Left out for Classic
   * (5 lines, 6 on 6x6), the default and every older room. In a pattern
   * room every `linesCompleted` is pattern cells marked.
   */
  pattern?: Exclude<WinPattern, 'classic'>;
}
/** The winning shapes the host can pick. Classic is the usual 5 lines (6 on 6x6). */
export type WinPattern = 'classic' | 'corners' | 'x' | 'plus' | 'frame' | 'full';
export const WIN_PATTERNS: readonly WinPattern[] = ['classic', 'corners', 'x', 'plus', 'frame', 'full'];
/** The turn limit in a Speed room. Not a picker option. */
export const SPEED_TURN_SECONDS = 10;
export const DEFAULT_ROOM_SETTINGS: Readonly<RoomSettings> = { turnSeconds: 30, botSpeed: 'normal', hints: 'off' };

/** The host's series choice, sent with `party:settings` `{ series }`. */
export type SeriesSetting = 'off' | 'bo3' | 'bo5';
export const SERIES_SETTINGS: readonly SeriesSetting[] = ['off', 'bo3', 'bo5'];

/** Teams mode: two teams, Red and Blue. */
export type TeamId = 'red' | 'blue';
export const TEAM_IDS: readonly TeamId[] = ['red', 'blue'];
/** The host's teams choice, sent with `party:settings` `{ teams }` on its own. */
export type TeamsSetting = 'off' | 'on';
export const TEAMS_SETTINGS: readonly TeamsSetting[] = ['off', 'on'];

/** A teammate's board, sent to you alone in a teams game: their layout as of the last call. */
export interface TeammateBoard {
  userId: string;
  layout: (number | null)[];
}

/** One row of the series table. `left`: no longer playing here; the score stays, greyed out. */
export interface PublicSeriesScore {
  userId: string;
  displayName: string;
  points: number;
  left: boolean;
  guest: boolean;
  bot: boolean;
}

/** A best-of series across rematches. Points first in `scores`. */
export interface PublicSeries {
  bestOf: 3 | 5;
  /** Wins needed: 2 of 3, 3 of 5. */
  target: number;
  /** Games counted so far. */
  games: number;
  scores: PublicSeriesScore[];
  /** Non-empty once won: they wear the crown until the next game starts a new series. */
  championUserIds: string[];
}

export interface PublicPlayer {
  userId: string;
  displayName: string;
  role: Role;
  ready: boolean;
  /** Live socket/heartbeat right now. False while dropped (grace) and while away. */
  connected: boolean;
  /** Grace ran out mid-game: still playing, the server auto-calls their turns. Always implies `connected: false`. */
  away: boolean;
  /** Null while a Blind game hides this player's count from you (anyone but you and your teammates). */
  linesCompleted: number | null;
  quit: boolean;
  /** Joined through an invite link without an account. Never host; nothing saved. Missing from older servers. */
  guest?: boolean;
  /**
   * A practice bot (id `bot-…`): plays from the same public view as everyone,
   * never hosts, has no profile. Null or missing for people.
   */
  bot?: { level: BotLevel } | null;
  /** Hints this player used this game (public, shown at game over). Missing from older servers. */
  hintsUsed?: number;
  /** Chosen avatar, or null/missing for the default initials disc. */
  avatar?: PublicAvatar | null;
  /** Teams mode: Red or Blue. Null (or missing on older servers) outside teams. */
  team?: TeamId | null;
}

/** One entry per number called, in call order. */
export interface CallRecord {
  number: number;
  /** Whose turn it was: the caller, or the player the server called for. */
  byUserId: string;
  /** True when the server picked the number (turn timer ran out, or the player is away). */
  auto: boolean;
  /** Epoch ms (server clock) of the call. */
  at: number;
}

/** A daily challenge room (see core/daily.ts). */
export interface PublicDaily {
  /** IST day, YYYY-MM-DD. */
  day: string;
  /** Daily #N since launch. */
  number: number;
  ranked: boolean;
}

/** One of your God mode swaps in the game in progress: the two numbers, after `afterCalls` calls (0 = before the first). */
export interface YourSwap {
  numbers: [number, number];
  afterCalls: number;
}

/** Your own board for "How it ended", once the game is over. */
export interface YourReplay {
  /** Your board as the game ended; the replay shows it from the first frame. */
  initialLayout: (number | null)[];
  /**
   * Only for a game resumed after a server restart: calls made before the
   * restart, whose board is unknown. The replay starts after them.
   */
  fromCalls?: number;
}

export interface PublicPartyState {
  roomCode: string;
  adminUserId: string;
  status: PartyStatus;
  /** This room's player cap (MIN_PLAYERS..MAX_PLAYERS). */
  maxPlayers: number;
  /** Turn limit and bot speed. Missing from older servers: treat as DEFAULT_ROOM_SETTINGS. */
  settings?: RoomSettings;
  players: PublicPlayer[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  /** Every call so far, oldest first; `calledNumbers` is the same list of numbers. */
  calls: CallRecord[];
  /** Everyone who finished line five on the same call; more than one means co-winners. */
  winnerUserIds: string[];
  /**
   * Epoch ms (server clock) when the current turn auto-resolves. Null while
   * no turn timer runs; in a game in progress that means it is paused
   * because nobody (non-quit) is connected.
   */
  turnEndsAt: number | null;
  /**
   * Epoch ms (server clock) when the game starts by itself: set in setup while
   * everyone is ready, null otherwise. Missing from older servers.
   */
  autoStartAt?: number | null;
  /** The host pressed Wait: no auto-start this setup round, the host starts by hand. */
  autoStartHeld?: boolean;
  /** The best-of series, or null when series play is off. Missing from older servers (off). */
  series?: PublicSeries | null;
  /** Server `Date.now()` when this state was sent — lets the client correct for clock skew. Missing from older servers. */
  serverNow?: number;
  /** Only in a daily challenge room: which daily, and whether this game counts for the day's board. */
  daily?: PublicDaily;
  yourLayout: (number | null)[];
  /** Sent to you alone, and only while you can use it in this game. */
  yourGodMode?: { on: boolean };
  /** Sent to you alone, with `yourGodMode`, once you swapped in this game: each swap, oldest first. */
  yourSwapLog?: YourSwap[];
  /** Sent to you alone, while you hold God mode and switched suggestions on: what to call, and what not to. */
  yourSuggestion?: {
    best: number | null;
    avoid: number[];
    /** Your chance to win after calling `best`, 0-100; only when the server knows it well. */
    winPercent?: number;
    /** How many points `best` beats the next best call by, with `winPercent`. */
    gainPercent?: number;
    /**
     * With God mode on: two of your own cells to swap first; `left` swaps in
     * the plan, this one included. `wins`: the plan completes your board (it
     * wins on the next call); otherwise it lines your board up for a fast win.
     * Off your turn only this comes (`best` null, `avoid` empty).
     */
    swap?: { a: number; b: number; left: number; wins?: boolean };
  };
  /**
   * Sent to you alone once the game is over: your own board as the game
   * started and each swap you made, for "How it ended". Missing from older
   * servers and before the end.
   */
  yourReplay?: YourReplay;
  /** A bot is (or was) in this game: practice, so nothing is recorded. Missing from older servers. */
  practice?: boolean;
  /**
   * The host left and no account was left to take over: the game plays on to
   * the end with no host (`adminUserId` is ''), and there is no rematch.
   * Missing from older servers.
   */
  hostLeft?: boolean;
  /**
   * Teams mode is on: two teams, the first teammate to finish wins for the
   * whole team, and partners see each other's boards. Missing from older servers (off).
   */
  teams?: boolean;
  /**
   * Who completed the winning lines (5, or 6 on 6x6). Outside teams it equals `winnerUserIds`; in a
   * teams game the winners are the finishers' whole teams. Empty when a team
   * won because the other one left. Missing from older servers.
   */
  finisherUserIds?: string[];
  /** Sent to you alone in a teams game in progress or over: your teammates' boards. */
  yourTeammates?: TeammateBoard[];
}

export interface AuthUser {
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  /**
   * Someone else set this password (seed, admin create or reset): the server
   * refuses everything but change-password until it is changed. Missing on
   * sessions stored by older builds, which counts as false.
   */
  mustChangePassword?: boolean;
  /**
   * A guest pass, not an account: good for `roomCode` only, for a few hours.
   * No lobby, no history, no account screens.
   */
  guest?: boolean;
  /** The one room a guest pass is for. Only set on guests. */
  roomCode?: string;
}

export interface SocketAck {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}
