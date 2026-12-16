/**
 * 'admin' can create/host parties and manage player accounts.
 * 'super_admin' can do everything 'admin' can, plus sees the in-game admin
 * view even when just playing in someone else's room, not just when hosting.
 */
export type Role = 'super_admin' | 'admin' | 'player';

/** The admin tier: 'admin' and 'super_admin'. */
export function isAdminTier(role: Role | undefined): boolean {
  return role === 'admin' || role === 'super_admin';
}

export interface GameRecord {
  roomCode: string;
  playedAt: string;
  /** Everyone else seated, by display name at the time (guests and bots included). */
  opponents: string[];
  won: boolean;
  // Added with profiles; records written before them have none of these.
  /** Numbers called by the end (or by the time this player quit). */
  calls?: number;
  /** Won together with someone else on the same call. */
  coWin?: boolean;
  /** Display names of the winners, empty when nobody won (a quit, an abandoned game). */
  winners?: string[];
  /** Account ids of the winners (guests and bots are not accounts). */
  winnerIds?: string[];
  /** This player's completed lines at the end. */
  lines?: number;
  /** Account ids of the other people seated (not guests or bots), for head-to-head records. */
  opponentIds?: string[];
  /** Calls made on this player's own turns (their own or auto-called for them). */
  turns?: number;
  /** The most lines this player was ever behind the leader during the game. */
  trailedBy?: number;
  /** Seats in the game, this player included. */
  seats?: number;
  /** This player left early (quit or removed): a loss. */
  quit?: boolean;
  /** Set only for a 6x6 game; absent means 5x5 (every record from before 6x6 existed). */
  boardSize?: 6;
  /** Set only for a Speed game (10 s turns, fast bots); absent means a normal game. */
  speed?: true;
  /** Set only for a Blind game (line counts hidden until the end); absent means a normal game. */
  blind?: true;
  /** Set only for a game played to a pattern (see game/win.pattern.ts); absent means Classic. `lines` is then pattern cells marked. */
  pattern?: StoredPattern;
}

/** The emoji avatar every account and guest can pick; `color` is a key of AVATAR_COLORS (see profile/avatar.ts). */
export interface AvatarChoice {
  emoji: string;
  color: string;
  /** Uploaded photo, by its random file token; the emoji shows when there is none. */
  photo?: string;
}

/** What clients get for a seat or a leaderboard row. `photoUrl` is relative to the API origin (`/api/avatars/...`). */
export interface PublicAvatar {
  emoji: string;
  color: string;
  photoUrl: string | null;
}

/** Running totals for profiles and badges. Unlike `games`, they survive the history cap. */
export interface PlayerTotals {
  coWins: number;
  currentStreak: number;
  bestStreak: number;
  /** Fewest calls in a 5x5 win, or null before the first one. (The name predates 6x6.) */
  fastestWin: number | null;
  /**
   * Fewest calls in a 6x6 win, or null before the first one. Missing in
   * totals saved before it existed: those are split by size on load (see
   * normalizeTotals in profile/stats.ts).
   */
  fastestWin6?: number | null;
  comebacks: number;
  /** Games that ended between midnight and 5 am, and between 5 and 8 am (see profile/stats.ts for the time zone). */
  nightGames: number;
  earlyGames: number;
  /** Games with 6 or more seats. */
  bigGames: number;
  /** Series won (alone or shared), from the engine's series-ended event. */
  seriesWins: number;
  /** Distinct people played with: account ids, or `name:<display name>` for records written before ids. */
  opponents: string[];
  /** Per opponent account id: [this player's wins, their wins, games together]. A co-win between them counts for neither. */
  h2h: Record<string, [number, number, number]>;
  /** Per opponent account id, for best-of series played together: [this player's series wins, theirs, series together]. Co-champions count for neither. */
  seriesH2h: Record<string, [number, number, number]>;
}

/** Practice games against bots, per level: [games, wins]. Kept apart from history and the leaderboard. */
export type BotRecord = Partial<Record<BotLevel, [number, number]>>;

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string;
  role: Role;
  /**
   * Goes in every token as `tv`; a token whose `tv` no longer matches is
   * refused. Bumped on password change/reset so old tokens stop working.
   * Files written before it existed load with 0 (see userStore).
   */
  tokenVersion: number;
  /**
   * The current password was set by someone else (seed, admin create or
   * admin reset), so the player must pick their own before doing anything
   * else. Cleared by a successful change-password. Files written before it
   * existed load with false (see userStore).
   */
  mustChangePassword: boolean;
  /** Finished games this player took part in, newest first: the last GAME_HISTORY_LIMIT (see userStore). */
  games: GameRecord[];
  /** Every finished game, including ones the history cap dropped from `games`. Files saved before the cap load with games.length. */
  gamesPlayed?: number;
  /** Games won, counted the same way as gamesPlayed. */
  gamesWon?: number;
  /**
   * When each recent game ended and whether this player won it, newest first:
   * every game of the last RECENT_RESULTS_WINDOW_MS, however many, up to
   * RECENT_RESULTS_LIMIT (see userStore). The week and month leaderboards
   * count from it, since `games` stops at GAME_HISTORY_LIMIT. Files saved
   * before it existed load with it seeded from `games`.
   */
  recent?: RecentResult[];
  /**
   * An admin granted this player account the in-game swap power (see
   * godmode/godMode.ts). Admin-tier accounts always have it. Missing means
   * false; only an explicit true is kept on save.
   */
  godMode?: boolean;
  /** Epoch ms the account was created; missing on accounts made before profiles. */
  createdAt?: number;
  /** The player's avatar choice; missing means the default initials disc. */
  avatar?: AvatarChoice;
  /** Running totals (see PlayerTotals). Seeded from `games` for files written before them. */
  totals?: PlayerTotals;
  /** Practice results against bots (see BotRecord). */
  botRecord?: BotRecord;
  /** Badges earned: id -> epoch ms (0 when it was earned before badges were tracked). */
  badges?: Record<string, number>;
  /**
   * Passkeys (WebAuthn credentials) that sign in to this account. Public keys
   * and metadata only. Missing means none. Owned by the sign-in routes (see
   * server/src/signin); an account save keeps the stored list.
   */
  passkeys?: StoredPasskey[];
  /** The Google account linked for "Sign in with Google", keyed on its `sub`. Missing means none. */
  google?: GoogleLink;
}

/** One registered passkey. Never holds anything secret: the private key stays on the authenticator. */
export interface StoredPasskey {
  /** Credential ID, base64url. Unique across every account. */
  id: string;
  /** COSE public key, base64url. */
  publicKey: string;
  /** Signature counter last seen; a later sign-in must report a higher one (or 0 from authenticators that keep none). */
  counter: number;
  /** Hints the browser gave for reaching the authenticator ("internal", "hybrid", "usb"...). */
  transports?: string[];
  /** The player's own label, e.g. "Pixel phone". */
  name: string;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms of the last sign-in with it; missing until then. */
  lastUsedAt?: number;
  /** Synced passkey (iCloud Keychain, Google Password Manager) rather than one bound to a single device. */
  backedUp?: boolean;
}

/** A linked Google account. `sub` is the key; the email is for display only. */
export interface GoogleLink {
  sub: string;
  email?: string;
  /** Epoch ms. */
  linkedAt: number;
}

/** One recent game: when it ended (epoch ms) and 1 if this player won it, else 0. A pair keeps the file small. */
export type RecentResult = [at: number, won: 0 | 1];

export type PartyStatus = 'setup' | 'in_progress' | 'finished';

/** Practice bot strength (see server/src/bot and docs/bot-poc.md). */
export type BotLevel = 'easy' | 'normal' | 'hard' | 'lethal';
export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard', 'lethal'];

/** Seconds a present player gets to call before the server calls for them (see room.settings.ts). */
export type TurnSeconds = 15 | 30 | 60 | 90;
export const TURN_SECONDS_OPTIONS: readonly TurnSeconds[] = [15, 30, 60, 90];

/** How long practice bots "think" before calling, relative to the normal pace. */
export type BotSpeed = 'relaxed' | 'normal' | 'fast';
export const BOT_SPEEDS: readonly BotSpeed[] = ['relaxed', 'normal', 'fast'];

/** Fair hints on your own turn (see hints/): none, HINTS_PER_GAME per player per game, or no limit. */
export type HintsSetting = 'off' | 'three' | 'unlimited';
export const HINTS_SETTINGS: readonly HintsSetting[] = ['off', 'three', 'unlimited'];
/** What 'three' allows each player per game. */
export const HINTS_PER_GAME = 3;

/**
 * The board's side: 5 (1-25, 12 lines, 5 to win) or 6 (1-36, 14 lines, 6 to
 * win). Everyone in a room plays the same size. See game/board.util.ts.
 */
export type BoardSize = 5 | 6;
export const BOARD_SIZES: readonly BoardSize[] = [5, 6];

/**
 * The shape that wins (see game/win.pattern.ts): 'classic' is today's rule
 * (5 lines, 6 on 6x6); the others win when every cell of the shape is marked.
 */
export type WinPattern = 'classic' | 'corners' | 'x' | 'plus' | 'frame' | 'full';
export const WIN_PATTERNS: readonly WinPattern[] = ['classic', 'corners', 'x', 'plus', 'frame', 'full'];
/** A pattern as settings and records store it: Classic is left out. */
export type StoredPattern = Exclude<WinPattern, 'classic'>;

/** Per-room choices the host makes in setup. Locked once the game starts, kept on Play again. */
export interface RoomSettings {
  turnSeconds: TurnSeconds;
  botSpeed: BotSpeed;
  hints: HintsSetting;
  /**
   * 6 for a 6x6 room. Left out for the classic 5x5 board (the default), so
   * a 5x5 room's settings, public state and snapshot look exactly as they
   * did before board sizes existed. Read it with `boardSizeOf`.
   */
  boardSize?: BoardSize;
  /**
   * true for a Speed room: every turn is `SPEED_TURN_SECONDS` long and the
   * bots play fast, whatever `turnSeconds` and `botSpeed` say (they are kept
   * as the host picked them and come back when Speed goes off). Left out when
   * off, so an ordinary room's settings, public state and snapshot look
   * exactly as they did before Speed existed. Read the effective values with
   * `turnSecondsOf` and `botSpeedOf` (party/room.settings.ts).
   */
  speed?: true;
  /**
   * Blind mode: while the game runs, each player sees only their own line
   * count (and their teammates' in a teams game); everyone's shows at the
   * end. Left out when off (the default), so a normal room's settings,
   * public state and snapshot look exactly as they did before Blind mode
   * existed. See party/blind.ts.
   */
  blind?: true;
  /**
   * The winning pattern, left out for Classic (the default), so a Classic
   * room's settings, public state and snapshot look exactly as they did
   * before patterns existed. Read it with `patternOf` (game/win.pattern.ts).
   * In a pattern game each player's `linesCompleted` is the pattern cells
   * they have marked.
   */
  pattern?: StoredPattern;
}

/** The turn limit in a Speed room. Not a picker option: only Speed uses it. */
export const SPEED_TURN_SECONDS = 10;

/** Today's behaviour: a 30 s turn limit, the normal bot pace and no hints (practice rooms start at 'three'). */
export const DEFAULT_ROOM_SETTINGS: Readonly<RoomSettings> = { turnSeconds: 30, botSpeed: 'normal', hints: 'off' };

/** The host's series choice: one-off games, or a best-of-3 / best-of-5 series across rematches. */
export type SeriesSetting = 'off' | 'bo3' | 'bo5';
export const SERIES_SETTINGS: readonly SeriesSetting[] = ['off', 'bo3', 'bo5'];

/** One seat's running series score. Kept when the seat leaves the room (shown greyed out). */
export interface SeriesScore {
  userId: string;
  /** The seat's name when it last played; the live seat name wins while it is still in the room. */
  displayName: string;
  /** Games won in this series (a co-win counts 1 for each co-winner). */
  points: number;
  guest: boolean;
  bot: boolean;
}

/**
 * A best-of series running across rematches (see party/series.ts). Every
 * finished game counts: 1 point per winner. The series ends when someone
 * reaches the majority (2 of 3, 3 of 5); co-winners who reach it on the same
 * game are co-champions. The finished series (and its crown) stays until the
 * next game starts, which begins a fresh one of the same length.
 */
export interface SeriesState {
  bestOf: 3 | 5;
  /** Finished games counted so far. */
  games: number;
  /** Everyone who played at least one game of the series, in first-played order. */
  scores: SeriesScore[];
  /** Who won the series; empty while it is still under way. */
  championUserIds: string[];
}

/**
 * Teams mode (see party/teams.ts): the room plays as two teams, Red and
 * Blue. Everyone still plays their own board; the first teammate to finish
 * wins for the whole team.
 */
export type TeamId = 'red' | 'blue';
export const TEAM_IDS: readonly TeamId[] = ['red', 'blue'];
/** The host's teams choice, sent with `party:settings` `{ teams }`. */
export type TeamsSetting = 'off' | 'on';
export const TEAMS_SETTINGS: readonly TeamsSetting[] = ['off', 'on'];

/**
 * A teammate's board as their partner sees it in a teams game (see
 * `yourTeammates` in gameEngine.toPublicState): the numbers as they stood
 * at the last call. Marks follow from the called numbers; the line count is
 * the teammate's public `linesCompleted`.
 */
export interface TeammateBoard {
  userId: string;
  layout: (number | null)[];
}

/** A seat played by a server-side practice bot. */
export interface BotInfo {
  level: BotLevel;
}

export interface PlayerState {
  userId: string;
  displayName: string;
  role: Role;
  /** cell index (row-major: 0-24 on a 5x5 board, 0-35 on a 6x6) -> number, or null while still being arranged */
  layout: (number | null)[];
  ready: boolean;
  connected: boolean;
  /** epoch ms when this player disconnected, used for the 30s grace timer */
  disconnectedAt: number | null;
  /** epoch ms of the last heartbeat ping (or join/reconnect), used to detect a stale connection even when no socket "disconnect" event ever fires (e.g. a phone screen turning off without closing the socket) */
  lastSeenAt: number;
  linesCompleted: number;
  /** Left the game early, by their own choice — counts as a loss and takes them out of the turn order. */
  quit: boolean;
  /**
   * Joined with a guest pass from an invite link, not an account (user id
   * `guest-...`). Plays by every rule, but is never host and never gets
   * game history.
   */
  guest: boolean;
  /**
   * Played by a practice bot added by the host (user id `bot-...`), or null
   * for a person. Like a guest it has no account, is never host and never
   * gets history; it is always connected and exempt from presence rules.
   * Any game with a bot seat is a practice game: nothing goes into anyone's
   * history; accounts only get it on their record against bots.
   */
  bot: BotInfo | null;
  /**
   * Guests only: a hash of the browser's device id (see guest.identity's
   * `deviceKey`), so a kick can also shut out a fresh guest pass minted from
   * the same browser. Null for accounts, bots, and guests whose client sent
   * no device id.
   */
  deviceKey: string | null;
  /**
   * Disconnect grace ran out during a game in progress. The player stays in
   * the game (board, turn order, can still win); their turns are auto-called
   * after a short delay. Cleared the moment they reconnect. Always implies
   * `connected === false`.
   */
  away: boolean;
  /**
   * The seat's holder switched the swap power on for this game (see
   * godmode/godMode.ts). Server-only: never in public state or snapshots,
   * cleared whenever a game starts or the room goes back to setup.
   */
  godModeOn?: boolean;
  /**
   * The holder switched God mode suggestions on for this game (see
   * godmode/godSuggest.ts). Server-only and cleared like `godModeOn`.
   */
  godSuggestOn?: boolean;
  /** Fair hints this player took in the current game (see hints/). Public; cleared when a game starts or the room goes back to setup. */
  hintsUsed?: number;
  /**
   * The hint given on this player's current turn, keyed by how many calls
   * had been made: asking again on the same turn gets it again for free.
   * Server-only, never in snapshots.
   */
  hintCache?: { calls: number; number: number; reason: string };
  /**
   * This game's board as it started, plus every swap the seat's holder made
   * (see `swapOwnCells`), for the holder's own swap log (`yourSwapLog`,
   * sent to this player alone while a God mode holder plays it). "How it
   * ended" never shows swaps: `yourReplay` is the final board, plus
   * `fromCalls` from here. Server-only and secret like `godModeOn`: never in
   * public state, snapshots or history. Set when a game starts, dropped when
   * the room goes back to setup.
   */
  layoutHistory?: LayoutHistory;
  /**
   * The seat's team while the room plays teams (`PartyState.teams`), missing
   * otherwise. Public: everyone sees who is on which team.
   */
  team?: TeamId;
}

/** One swap of two cells on a player's own board, after `afterCalls` calls had been made. */
export interface LayoutSwap {
  /** Cell indexes (row-major). */
  a: number;
  b: number;
  /** How many calls had been made when the swap happened (0 = before the first call). */
  afterCalls: number;
}

/** A player's own board through one game: where it started and each swap since. */
export interface LayoutHistory {
  initial: (number | null)[];
  swaps: LayoutSwap[];
  /**
   * How many calls had been made when `initial` was taken: 0 for a history
   * started with the game, more for one started when a game was restored
   * after a server restart (swaps are never saved, so the board before that
   * can't be known; a teams game saves only the ones since the last call).
   * The replay starts there.
   */
  fromCalls?: number;
}

/** One entry per number called, in call order. */
export interface CallRecord {
  number: number;
  /** Whose turn it was: the caller, or the player the server called for. */
  byUserId: string;
  /** True when the server picked the number (turn timer ran out, or the player is away). */
  auto: boolean;
  /** Epoch ms of the call. */
  at: number;
}

/** Who the host kicked out of a room's guest seats; they can't come back to that room. */
export interface KickedGuests {
  /** Guest ids (`guest-...`) of kicked guest passes. */
  guestIds: Set<string>;
  /** Device keys (hashed device ids) of the browsers those guests used. */
  deviceKeys: Set<string>;
}

export interface PartyState {
  roomCode: string;
  /**
   * The host's user id, or '' once the last account left a game in progress
   * or its results screen while guests were still playing (`hostLeft`).
   */
  adminUserId: string;
  /**
   * The last account left while guests were still in the room: nobody is
   * host (`adminUserId` is ''), the game plays on to the end on turns and
   * auto-calls, and there is no rematch. The room closes when the last
   * person leaves it (or the finished-room sweep).
   */
  hostLeft: boolean;
  /** Guests the host kicked, kept for the room's whole life. */
  kickedGuests: KickedGuests;
  /**
   * Epoch ms of the last thing a person (not a bot) did in the room: joining,
   * arranging a board, readying, starting, adding a bot and so on. Heartbeats
   * don't count. Bots in a room left idle in setup for
   * `timing.idleSetupBotsMs` are sent away to free their pool slots.
   */
  lastHumanActivityAt: number;
  status: PartyStatus;
  maxPlayers: number;
  /** The host's choices for this room (turn limit, bot pace). Only changed in setup. */
  settings: RoomSettings;
  players: Map<string, PlayerState>;
  /** fixed round-robin order, decided once the game starts */
  turnOrder: string[];
  currentTurnIndex: number;
  calledNumbers: number[];
  /** Same calls as `calledNumbers`, with who they were for and whether the server made them. */
  calls: CallRecord[];
  /** Every player who completed the winning line count (5, or 6 on a 6x6 board) on the same call is a co-winner. */
  winnerUserIds: string[];
  createdAt: number;
  /** Epoch ms when the game last finished (null otherwise); idle finished parties are swept after a TTL. */
  finishedAt: number | null;
  /** The host pressed Wait on the auto-start countdown: no auto-start until the room is next back in setup (Play again, End game). */
  autoStartHeld?: boolean;
  /** The running best-of series, or missing / null when series play is off. */
  series?: SeriesState | null;
  /**
   * A mode that forbids hints (e.g. a daily challenge) sets this: the room's
   * hints read as 'off' whatever `settings.hints` holds, and the host can't
   * turn them on. Written to snapshots only when true.
   */
  hintsLocked?: boolean;
  /** Set only on a daily challenge room (see server/src/daily). */
  daily?: DailyRoom;
  /** Teams mode is on (see party/teams.ts): every seat has a `team`. Missing means off. */
  teams?: boolean;
  /**
   * Who completed their board on the call that ended the game (empty for a
   * win by default). Outside teams it equals `winnerUserIds`; in a teams
   * game the winners are every teammate of a finisher. Set when a game
   * finishes, dropped when the room goes back to setup.
   */
  finisherUserIds?: string[];
}

/** A daily bot seat: which of the day's bots plays it. */
export interface DailyBotSeat {
  userId: string;
  /** 1..3, the bot's place in the day's plan. */
  seat: number;
  level: BotLevel;
}

/**
 * A daily challenge room: one person against the day's three bots, all
 * fixed by the day's seed. No host controls (bots, kicks, settings, Play
 * again); the game is the same for everyone.
 */
export interface DailyRoom {
  /** The IST day, `YYYY-MM-DD`. */
  day: string;
  /** Daily #N since launch. */
  number: number;
  /** This game counts for the day's board. Decided again when it starts. */
  ranked: boolean;
  /** The day's seed (bots' boards and calls). Server-only. */
  seed: number;
  /** The person playing. */
  playerId: string;
  bots: DailyBotSeat[];
  /** Every seat's user id in the day's turn order. */
  order: string[];
}

/** What a daily room tells its player. */
export interface PublicDaily {
  day: string;
  number: number;
  ranked: boolean;
}

export interface PublicPlayer {
  userId: string;
  displayName: string;
  role: Role;
  ready: boolean;
  /** Live socket/heartbeat right now. False during the disconnect grace and while away. */
  connected: boolean;
  /** Grace ran out mid-game: still playing, turns auto-called. See the contract on PublicPartyState. */
  away: boolean;
  /**
   * Completed lines, or in a pattern game the pattern cells marked. Null while a Blind game runs and this viewer may not
   * see this player's count (anyone but themselves and their teammates).
   * See the contract on PublicPartyState.
   */
  linesCompleted: number | null;
  quit: boolean;
  /** Playing on a guest pass, not an account: clients show a "Guest" tag. */
  guest: boolean;
  /** A practice bot and its level, or null for a person: clients show a "Bot" tag. */
  bot: BotInfo | null;
  /** Fair hints this player took in the current (or just finished) game. See the contract on PublicPartyState. */
  hintsUsed: number;
  /** The player's chosen avatar, or null for the default initials disc (always null for bots). */
  avatar: PublicAvatar | null;
  /** The seat's team in a teams room, null otherwise. See the contract on PublicPartyState. */
  team: TeamId | null;
}

/** A row of the series table: a live seat, or someone who left (`left: true`, shown greyed out). */
export interface PublicSeriesScore {
  userId: string;
  displayName: string;
  points: number;
  /** No longer playing in this room (left, kicked, or quit the game in progress). Their score stays. */
  left: boolean;
  guest: boolean;
  bot: boolean;
}

/** The series as every player sees it. See the contract on PublicPartyState. */
export interface PublicSeries {
  bestOf: 3 | 5;
  /** Wins needed to take the series: 2 of 3, 3 of 5. */
  target: number;
  games: number;
  /** Points first, then first-played order. While the series runs, seated players who haven't played yet show at 0. */
  scores: PublicSeriesScore[];
  /** Non-empty once the series is won: they wear the crown until the next game starts a new series. */
  championUserIds: string[];
}

/**
 * Client contract (game rules, server is the source of truth):
 *
 * Players: MIN_PLAYERS = 2, MAX_PLAYERS = 8 per room (`maxPlayers` below is
 * this room's cap). A 9th join gets the generic join error.
 *
 * Presence, per player:
 *  - `connected: true`                  playing normally.
 *  - `connected: false, away: false`    dropped, inside the 30s grace. Turns use the normal 30s timer.
 *  - `connected: false, away: true`     grace ran out mid-game. Still in the game with their board,
 *                                       still in the turn order, can still win (co-winners included).
 *                                       On their turn the server auto-calls after ~1.5s
 *                                       (`turnEndsAt` shows that short deadline). Reconnecting
 *                                       (presence:ping or party:join) clears `away`; if it's
 *                                       their turn they get a fresh full turn window.
 *  - In setup, a lapsed grace still removes the player (`party:removed`, reason 'timeout').
 *  - Host away mid-game: the host role moves to the first connected player; the old host
 *    stays in the game as away. With nobody connected the role stays put and moves to
 *    whoever reconnects first.
 *  - Nobody (non-quit) connected mid-game: the game pauses (`turnEndsAt: null`, no
 *    auto-calls). If that lasts 5 minutes the party is closed with no history
 *    (`party:closed` + `party:removed` reason 'closed').
 *  - Only `game:quit` and host kicks count as quits (loss recorded, out of the turn
 *    order, `away` cleared); only they can leave a single player to win by default.
 *    A host can kick an away player.
 *
 * Guests (`guest: true`, joined through an invite link without an account):
 * every rule above applies to them, and they take a seat like anyone else.
 * They are never host: host hand-off and the away-host move skip them. When
 * the last account leaves:
 *  - in setup, the room is closed (`party:removed` reason 'closed');
 *  - mid-game or on the results screen with a guest still in it, the room
 *    turns host-less (`hostLeft: true`, `adminUserId: ''`): the game plays
 *    on to the end (turns and auto-calls need no host), nobody can kick, end
 *    or restart, and the room closes once its last person leaves (or the
 *    finished-room sweep runs). Clients say there is no rematch.
 * Their games are never written to history. A guest the host kicks can't
 * come back to that room: the guest id and its browser's device id are kept
 * on the room (`party:join` and a new guest pass for it are refused).
 *
 * Names: no two seats show the same name (case and spacing ignored). A guest
 * can't pick a name already in the room, or "Bot <n>". An account whose name
 * a guest already took keeps it, and the guest seat shows as "<name> (guest)";
 * the guest hears `party:notice` `{ roomCode, message }`. A second account
 * with the same name shows as "<name> (2)"; a bot in the way is renamed.
 *
 * Bots (`bot: { level }`, added by the host with `party:addBot`, or by
 * `party:practice`): never host, always connected, never away. Humans only
 * count for presence: a room whose humans are all gone pauses and closes
 * like an empty one, and a room left with only bots closes.
 * A game with any bot seat is a practice game: no history for anyone
 * (`practice: true` below). Bot seats stay when the room goes back to setup
 * (Play again, End game) and ready themselves again. A room left in setup
 * with no human action for `idleSetupBotsMs` (20 min) sends its bots away to
 * free their pool slots; the room hears `party:notice`.
 *
 * Auto-start: in setup, once there are at least 2 players, every one of them
 * is ready and at least one person (not a bot) is connected, the server
 * starts a countdown (`AUTO_START_MS`, 5 s) and sends its deadline as
 * `autoStartAt` (correct it with `serverNow`). When it runs out the game
 * starts through the same `startGame` call as the host's Start. It stops
 * (`autoStartAt: null`) the moment that no longer holds, and starts again
 * from the full 5 s when it holds again; a change of seats (join, leave,
 * kick, bot added or removed) or settings during the countdown also starts
 * it again. The host can press Start (`game:start`) at any time, or Wait:
 *   emit `game:holdAutoStart` `{ roomCode }`  ack `{ ok: true }` | `{ ok: false, error }`
 * which stops the countdown for this setup round (`autoStartHeld: true`):
 * the host starts by hand. Play again and End game clear it.
 *
 * Room settings (`settings`): the turn limit (15, 30, 60 or 90 s) and the
 * practice bot pace ('relaxed', 'normal', 'fast'). Only the host changes
 * them, only in setup:
 *   emit `party:settings` `{ roomCode, turnSeconds?, botSpeed?, boardSize?, speed?, blind?, pattern? }`  ack `{ ok: true }` | `{ ok: false, error }`
 * Unknown values are refused. Everyone else in the room hears `party:notice`.
 * They stay for Play again and End game. Away players keep the short
 * auto-call delay whatever the limit.
 *
 * Board size (`settings.boardSize`): 5 (left out, the default) or 6. A 6x6
 * board holds 1-36 and has 14 lines (6 rows, 6 columns, 2 diagonals); 6
 * lines win. The host picks it in setup like the other settings; a change
 * clears every board in the room and un-readies everyone (bots arrange
 * again by themselves). `yourLayout`, `party:setBoard` and calls follow the
 * size. A daily challenge is always 5x5.
 *
 * Speed (`settings.speed`): true for a Speed room, left out when off. The
 * host turns it on or off in setup, with the other settings (`party:settings`
 * `{ roomCode, speed: true | false }`). While it is on every turn is 10 s
 * (`SPEED_TURN_SECONDS`) and the bots play fast; `turnSeconds` and `botSpeed`
 * are locked (changing them is refused) and keep the host's earlier values,
 * which are back when Speed goes off. Players who run out of time still get a
 * number called for them. Not in a daily challenge.
 *
 * Series (`series`, null when off): the host picks Off, Best of 3 or Best of 5
 * with the same event, `party:settings` `{ roomCode, series: 'off' | 'bo3' | 'bo5' }`,
 * only in setup and only between series (before its first game finishes, or
 * after it is won); mid-series it is refused. Every finished game gives each
 * winner 1 point (co-winners 1 each); End game counts nothing. The first to
 * the majority (2 of 3, 3 of 5) wins the series, co-winners who reach it on
 * the same game are co-champions (`championUserIds`). Players who leave keep
 * their score (`left: true`); new joiners start at 0; bots count like anyone.
 * A won series and its crown stay until the next game starts, which begins a
 * fresh series of the same length. The score survives a server restart.
 * In a teams game every member of a winning team gets the point: the series
 * is scored per player, so the table stays right when teams are reshuffled.
 *
 * Teams (`teams: true`, each player's `team` 'red' or 'blue'): the host turns
 * them on or off and arranges them, in setup only, with `party:settings`:
 *   `{ roomCode, teams: 'on' | 'off' }`         on: seats split Red, Blue, Red... in join order
 *   `{ roomCode, shuffleTeams: true }`          random split, sizes differ by at most 1
 *   `{ roomCode, teamMove: { userId, team } }`  moves one seat (any seat, bots included)
 * each on its own (not mixed with other settings). Anyone who joins later
 * (bots too) goes to the smaller team (Red on a tie). Any split is allowed,
 * uneven ones too (3 v 1 as a handicap), but Start (and auto-start) is
 * refused while a team is empty. Teams stay for Play again and End game.
 * Turn order alternates teams (Red, Blue, Red...), each team in a random
 * order, the bigger team first when they differ, a random team first when
 * even. Everyone plays their own board; the first teammate to finish wins
 * for the whole team: `winnerUserIds` lists every team member still in the
 * game, `finisherUserIds` who completed the board. Finishers on both teams
 * on the same call: both teams win (team co-winners, a draw). If every
 * player of one team quits or is kicked, the other team wins by default.
 * While a teams game runs (and on its results screen) each player's own
 * state carries `yourTeammates`: their teammates' boards as of the last
 * call (a God mode swap since the last call stays hidden, like the public
 * line counts). Never an opponent's board. A bot seat gets its teammates'
 * boards too, like a person in that seat (team-aware bots).
 *
 * Blind mode (`settings.blind: true`, left out when off): the host turns it
 * on or off in setup like the other settings, `party:settings`
 * `{ roomCode, blind: true | false }`. Not in a daily challenge. While a
 * Blind game is in progress each player's state carries only their own
 * `linesCompleted` (and their teammates' in a teams game); every other
 * player's is null. A TV sees none. Nothing else that would give a count
 * away is sent either: bots and hints work from the same hidden view.
 * Called numbers stay public. Once the game is finished every count shows
 * (results, How it ended). Bots and God mode: unchanged rules (a God mode
 * holder's suggestions still read every board).
 *
 * Patterns (`settings.pattern`, left out for 'classic'): the host picks the
 * winning shape in setup, `party:settings` `{ roomCode, pattern }` with
 * 'classic' | 'corners' | 'x' | 'plus' | 'frame' | 'full' (see
 * game/win.pattern.ts for the cells on 5x5 and 6x6). Not in a daily
 * challenge. A pattern game is won when every cell of the pattern is
 * marked (co-winners and teams as usual), and every `linesCompleted` is the
 * pattern cells marked instead of lines (Blind hides it the same way).
 *
 * Hints (`settings.hints`): 'off', 'three' (HINTS_PER_GAME per player per
 * game) or 'unlimited'. The host sets it with `party:settings` `{ roomCode, hints }`
 * like the other settings. New rooms start 'off'; rooms made by
 * `party:practice` start 'three'. A room whose mode forbids hints reads
 * 'off' and refuses any other value. On your own turn:
 *   emit `party:hint` `{ roomCode }`  ack `{ ok: true, number, reason, left }` | `{ ok: false, error }`
 * `number` is an uncalled number, `reason` a short phrase about your own
 * board ("completes your 3rd line"), `left` the hints you have left this
 * game (null when unlimited). The hint is worked out from what you can see
 * only: your board, the calls and the public line counts, never another
 * board. Only you get it. Asking again on the same turn returns the same
 * hint without using another. Each player's `hintsUsed` is public, so the
 * results screen can say who used hints. Bots never use them.
 *
 * Calls: `calls` lists every call in order as `{ number, byUserId, auto, at }`.
 * `byUserId` is whose turn it was; `auto: true` means the server picked it (turn timer
 * or away player), so a client can show "auto-called for X". `calledNumbers` is the same
 * list of numbers, kept for older clients.
 *
 * End game (host only, `status === 'in_progress'`):
 *   emit  `game:end` `{ roomCode }`  ack `{ ok: true }` | `{ ok: false, error }`
 *   Errors: 'Room not found.', 'There is no game in progress to end.',
 *           'Only the host can end the game.'
 *   Effect: back to `status: 'setup'`, no winner, no game history for anyone
 *   (losses already recorded by earlier quits stay). Called numbers, calls, winners and
 *   turn order are cleared; every board is cleared and everyone is un-ready (same as
 *   `game:restart`). Quit, disconnected or away non-host players are dropped and get
 *   `party:removed` `{ roomCode, reason: 'ended' }`. Then everyone left gets `state`,
 *   and the room gets `game:ended` `{ roomCode, byUserId }` (byUserId = the host).
 */
export interface PublicPartyState {
  roomCode: string;
  adminUserId: string;
  status: PartyStatus;
  /** This room's player cap (2..MAX_PLAYERS). */
  maxPlayers: number;
  /** The host's room settings. See the contract above. */
  settings: RoomSettings;
  players: PublicPlayer[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  /** Every call so far, oldest first. See the contract above. */
  calls: CallRecord[];
  winnerUserIds: string[];
  /** Epoch ms when the current turn auto-resolves; null when no turn timer is running. */
  turnEndsAt: number | null;
  /** A bot is seated: this game is practice and is not recorded for anyone. */
  practice: boolean;
  /** The last account left (see PartyState.hostLeft): no host (`adminUserId` ''), the game plays on, no rematch. */
  hostLeft: boolean;
  /** Epoch ms when the game starts by itself (setup, everyone ready); null when no auto-start countdown is running. See the contract above. */
  autoStartAt: number | null;
  /** The host pressed Wait for this setup round: the host starts by hand. */
  autoStartHeld: boolean;
  /** The running best-of series, or null when series play is off. See the contract above. */
  series: PublicSeries | null;
  /** Teams mode is on: every player has a `team`. See the contract above. */
  teams: boolean;
  /** Who completed their board on the call that ended the game; empty for a win by default. See the contract above. */
  finisherUserIds: string[];
  /** Server's Date.now() when this state was serialised, so clients can correct `turnEndsAt` and `autoStartAt` for clock skew. */
  serverNow: number;
  /** Only in a daily challenge room: which daily, and whether this game counts. */
  daily?: PublicDaily;
}

/** `profile:badges`: badges the game that just ended earned you (ids from profile/badges.ts). */
export interface BadgesEarnedEvent {
  roomCode: string;
  badges: { id: string; name: string; icon: string }[];
}
