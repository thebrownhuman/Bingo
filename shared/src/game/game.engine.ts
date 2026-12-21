import { BotLevel, LayoutHistory, PartyState, PlayerState, PublicAvatar, PublicPartyState, PublicPlayer, Role, TeammateBoard } from '../types';
import { partyStore } from '../party/party.store';
import { isBlind, linesSeenBy } from '../party/blind';
import { NUMBERS_MIN, boardSizeOf, boardSpec, isFullBoard, pickRandomRemaining, randomFullLayout, shuffle } from './board.util';
import { hasWonPattern, patternOf, progressOn } from './win.pattern';
import {
  GUEST_BOT_NAME_ERROR,
  GUEST_CREATE_ERROR,
  GUEST_KICKED_ERROR,
  MAX_KICKED_GUESTS,
  GUEST_NAME_TAKEN_ERROR,
  isBotStyleName,
  isGuestId,
  sameDisplayName,
} from '../guest/guest.rules';
import {
  BOT_HOST_ONLY_ERROR,
  BOT_LEVEL_ERROR,
  BOT_ROOM_FULL_ERROR,
  BOT_SETUP_ONLY_ERROR,
  BOT_UNAVAILABLE_ERROR,
  isBotId,
  isBotLevel,
  newBotId,
} from '../bot/bot.identity';
import {
  HINTS_LOCKED_ERROR,
  SETTINGS_HOST_ONLY_ERROR,
  SETTINGS_SETUP_ONLY_ERROR,
  applySettingsPatch,
  assertSpeedLock,
  describeSettingsChange,
  isSpeed,
  hintsSettingOf,
  parseSettingsPatch,
  turnTimeoutFor,
} from '../party/room.settings';
import {
  SERIES_LOCKED_ERROR,
  SERIES_SETTING_ERROR,
  SeriesResult,
  canChangeSeries,
  describeSeriesSetting,
  isSeriesOver,
  isSeriesSetting,
  newSeries,
  publicSeries,
  recordSeriesGame,
  seriesResult,
  seriesSettingOf,
} from '../party/series';
import {
  CLOSE_HOST_ONLY_ERROR,
  PARTY_CLOSED_ERROR,
  TRANSFER_HOST_ONLY_ERROR,
  TRANSFER_MISSING_ERROR,
  TRANSFER_SELF_ERROR,
  describeHostTransfer,
  hostTransferBlock,
} from '../party/host.controls';
import {
  TEAMS_OFF_ERROR,
  TEAM_MOVE_ERROR,
  TeamsChange,
  describeTeamsChange,
  lastSideStanding,
  parseTeamsPatch,
  setTeams,
  shuffleTeams,
  smallerTeam,
  teamTurnOrder,
  teammateBoards,
  teamsKey,
  teamsStartBlock,
  winnersFor,
} from '../party/teams';

export const DISCONNECT_GRACE_MS = 30_000;
/** If no heartbeat ping arrives within this window, treat the player as disconnected even though their socket never fired a "disconnect" event (e.g. a phone screen turning off can leave the socket half-open for a long time). Client pings every 2s, so this tolerates a couple of missed beats before flipping. */
export const HEARTBEAT_TIMEOUT_MS = 6_000;
/** How long a present-and-connected player gets to actually take their turn before the server picks a number for them. Independent of disconnect handling — this covers someone who's just sitting on the screen not tapping anything. */
export const TURN_TIMEOUT_MS = 30_000;
/** How long the server waits before auto-calling on an away player's turn (their disconnect grace already ran out). */
export const AWAY_TURN_DELAY_MS = 1_500;
/**
 * How long past the deadline players see the server still takes a present
 * player's own tap before auto-calling for them. A tap made as the ring hits
 * zero needs a moment to reach the server; without this the server picked a
 * random number for that player at the same instant, which could finish
 * someone else's board while the tapped (winning) number was turned away.
 * The deadline in `turnEndsAt` stays the real turn limit; this is never shown.
 */
export const TURN_GRACE_MS = 1_500;
/** What a call that reaches the server after the game ended is told. */
export const GAME_ALREADY_OVER_ERROR = 'Too late: the game is already over.';
/** A game in progress with no (non-quit) player connected for this long is closed without recording history. */
export const ABANDONED_GAME_MS = 5 * 60_000;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
/** A finished party nobody has restarted or left within this window is closed by the sweep. */
export const FINISHED_PARTY_TTL_MS = 10 * 60_000;
/**
 * After a server restart every restored player starts offline. This is how
 * long they get to reconnect before the usual lapse applies (away mid-game,
 * removed in setup). Longer than the normal 30s grace because a redeploy is
 * the server's fault: container start plus the client's reconnect backoff
 * (up to ~5s between tries) plus phones waking up all have to fit in it.
 */
export const RESTORE_GRACE_MS = 60_000;
/**
 * Bots in a room that sits in setup with no person doing anything (heartbeats
 * don't count) for this long are sent away, so they don't hold pool slots
 * forever. 20 minutes: well past a slow board arrangement or waiting for a
 * friend, short enough that a forgotten tab frees its bots.
 */
export const IDLE_SETUP_BOTS_MS = 20 * 60_000;
/** How long the auto-start countdown runs once everyone in setup is ready. The one place to change it. */
export const AUTO_START_MS = 5_000;
export const AUTO_START_HOST_ONLY_ERROR = 'Only the host can hold the countdown.';
export const AUTO_START_SETUP_ONLY_ERROR = 'The game has already started.';
/** One generic message for every way a join can fail on the room itself, so room codes can't be probed. */
export const JOIN_ERROR = 'Room not found or not joinable.';
/** A player who quit or was removed from the game in progress tries to join it again. */
export const QUIT_REJOIN_ERROR = "You left this game or were removed from it. You can join this room again once the game ends.";

/** Why a player was taken out of a party; sent to them as `party:removed`'s `reason`. 'ended': the host ended the game (`game:end`). */
/** 'closed': the room closed by itself (emptied, abandoned, expired); 'hostClosed': the host pressed Close party. */
export type RemovalReason = 'restart' | 'ended' | 'timeout' | 'kicked' | 'closed' | 'hostClosed';

/** Who closed a room with Close party; null when it closed by itself. */
export interface ClosedBy {
  userId: string;
  displayName: string;
}

/** What `party:join` (and the guest pass route) answer for a code with no room: a host-closed room says so. */
export function missingRoomError(roomCode: unknown): string {
  return partyStore.closedInfo(roomCode) ? PARTY_CLOSED_ERROR : JOIN_ERROR;
}

export interface Timing {
  disconnectGraceMs: number;
  heartbeatTimeoutMs: number;
  turnTimeoutMs: number;
  awayTurnDelayMs: number;
  turnGraceMs: number;
  abandonedGameMs: number;
  finishedPartyTtlMs: number;
  restoreGraceMs: number;
  idleSetupBotsMs: number;
  autoStartMs: number;
}

export const DEFAULT_TIMING: Readonly<Timing> = {
  disconnectGraceMs: DISCONNECT_GRACE_MS,
  heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
  turnTimeoutMs: TURN_TIMEOUT_MS,
  awayTurnDelayMs: AWAY_TURN_DELAY_MS,
  turnGraceMs: TURN_GRACE_MS,
  abandonedGameMs: ABANDONED_GAME_MS,
  finishedPartyTtlMs: FINISHED_PARTY_TTL_MS,
  restoreGraceMs: RESTORE_GRACE_MS,
  idleSetupBotsMs: IDLE_SETUP_BOTS_MS,
  autoStartMs: AUTO_START_MS,
};

/** The timeouts actually in use. Defaults to the constants above; tests shorten them via `configureTiming`. */
export const timing: Timing = { ...DEFAULT_TIMING };

export function configureTiming(overrides: Partial<Timing>): void {
  Object.assign(timing, overrides);
}

const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>(); // key: `${roomCode}:${userId}`
const turnTimers = new Map<string, ReturnType<typeof setTimeout>>(); // key: roomCode
/** Epoch ms when the current turn's timer fires, so clients can show a countdown. key: roomCode */
const turnDeadlines = new Map<string, number>();
/** Running while a game in progress has nobody connected; closes the party when it fires. key: roomCode */
const abandonTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * The auto-start countdown of a room in setup where everyone is ready.
 * `at` is when it fires (sent to clients as `autoStartAt`); `key` is the
 * seats and settings it was started for: a change restarts it. Never
 * saved: a restored room starts a fresh one. key: roomCode
 */
const autoStarts = new Map<string, { timer: ReturnType<typeof setTimeout>; at: number; key: string }>();

type StateChangeListener = (party: PartyState) => void;
type PartyClosedListener = (roomCode: string, closedBy: ClosedBy | null) => void;
type PlayerRemovedListener = (roomCode: string, userId: string, reason: RemovalReason) => void;
/** A line for people in the room (`party:notice`): to `userIds` only, or everyone when null. */
type NoticeListener = (roomCode: string, message: string, userIds: string[] | null) => void;

/** Registered once by the socket layer so internal timers can push a fresh broadcast without every caller having to thread a callback through. */
let stateChangeListener: StateChangeListener | null = null;
/** Registered once by the socket layer to tell anyone still in the room that it's gone. */
let partyClosedListener: PartyClosedListener | null = null;
/** Registered once by the socket layer so a removed player's sockets hear `party:removed` and leave the room. */
let playerRemovedListener: PlayerRemovedListener | null = null;
/** Registered once by the socket layer to deliver `party:notice`. */
let noticeListener: NoticeListener | null = null;
/** Told when a best-of series is won (see `gameEngine.onSeriesEnded`). */
const seriesEndedListeners = new Set<(result: SeriesResult) => void>();

/** Extra listeners (the practice bots), called after the socket layer's own. See `gameEngine.subscribe`. */
export interface EngineObserver {
  stateChange?: StateChangeListener;
  partyClosed?: PartyClosedListener;
  playerRemoved?: PlayerRemovedListener;
}
const observers = new Set<EngineObserver>();

/**
 * Plays the bot seats. Registered by the bot service (bot.service.ts), so
 * the engine never imports the bot code. Without one, `addBot` is refused.
 */
export interface BotDriver {
  /** Throws (with a message fit for players) when no bot is free to play another seat. */
  assertCapacity(): void;
  /** Starts a bot playing this seat, which already exists in the room. */
  attach(roomCode: string, userId: string, level: BotLevel): void;
  /** Whether a bot is playing this seat right now (a finished game's bots stop). */
  isPlaying(roomCode: string, userId: string): boolean;
}
let botDriver: BotDriver | null = null;

/**
 * The daily challenge (server/src/daily) hears its rooms' games start and
 * end. Registered by the daily service, so the engine never imports it.
 */
export interface DailyHooks {
  /** A daily room's game just started (before it is broadcast): may turn `party.daily.ranked` off. */
  started(party: PartyState): void;
  /** It ended: 'finished' with winners, or 'left' (the player quit, or the room closed mid-game). */
  ended(party: PartyState, how: 'finished' | 'left'): void;
}
let dailyHooks: DailyHooks | null = null;

export function setDailyHooks(hooks: DailyHooks | null): void {
  dailyHooks = hooks;
}

/** Host controls a daily room doesn't have: its seats, settings and single game are fixed. */
export const DAILY_LOCKED_ERROR = "The daily challenge is the same for everyone, so that can't be changed here.";

function refuseInDaily(party: PartyState): void {
  if (party.daily) throw new GameError(DAILY_LOCKED_ERROR);
}

function tellDaily(label: string, fn: (hooks: DailyHooks) => void): void {
  const hooks = dailyHooks;
  if (hooks) callSafely(`daily ${label}`, () => fn(hooks));
}

/** Runs one listener; a listener that throws never stops the others or the engine. */
function callSafely(label: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error(`[game] ${label} listener failed:`, err);
  }
}

function emitStateChange(party: PartyState): void {
  // Before anyone hears about the change, so the state they get already
  // carries the countdown it started or stopped.
  gameEngine.syncAutoStart(party);
  if (stateChangeListener) callSafely('stateChange', () => stateChangeListener!(party));
  for (const o of [...observers]) if (o.stateChange) callSafely('stateChange', () => o.stateChange!(party));
}

function emitPartyClosed(roomCode: string, closedBy: ClosedBy | null): void {
  if (partyClosedListener) callSafely('partyClosed', () => partyClosedListener!(roomCode, closedBy));
  for (const o of [...observers]) if (o.partyClosed) callSafely('partyClosed', () => o.partyClosed!(roomCode, closedBy));
}

export class GameError extends Error {}

/** Per-recipient only, never shared: sent to a holder of the swap power while they play a game (see godmode/godMode.ts). */
export interface YourGodMode {
  /** Switched on for this game. */
  on: boolean;
}

/**
 * Per-recipient only, never shared: a God mode holder who switched
 * suggestions on gets the number to call and the numbers not to, computed
 * with every board known (see godmode/godSuggest.ts). Only numbers, never
 * anyone else's board.
 */
export interface YourSuggestion {
  best: number | null;
  avoid: number[];
  /** The holder's chance to win after calling `best`, 0-100; only when it is known well. */
  winPercent?: number;
  /** How many points `winPercent` beats the next best number's by; only with `winPercent`. */
  gainPercent?: number;
  /**
   * With swaps on: two of the holder's own cells (row-major indexes) to swap
   * now, the swaps the plan takes in all, and whether the plan wins (false: it
   * lines the board up for a later win). Off the holder's turn this is all
   * there is (`best` null, no `avoid`).
   */
  swap?: { a: number; b: number; left: number; wins: boolean };
}

/**
 * Per-recipient only, never shared: once a game is over, the recipient's own
 * board for "How it ended". Every other player's board stays private.
 */
export interface YourReplay {
  /**
   * The board as the game ended, shown from the replay's first frame. God
   * mode swaps never show: the replay plays as if this was the board all game.
   */
  initialLayout: (number | null)[];
  /**
   * Only when above 0: the replay starts after this many calls, where a game
   * restored after a server restart resumed (the board before is unknown).
   */
  fromCalls?: number;
}

/**
 * Per-recipient only, never shared: one entry of a God mode holder's own swap
 * log for the game in progress. Built from their in-memory board history, so
 * it is never in a snapshot; a game restored after a restart starts a new log.
 */
export interface YourSwap {
  /** The two numbers swapped, in the order they were picked. */
  numbers: [number, number];
  /** How many calls had been made then: the swap came after call `afterCalls` (0 = before the first call). */
  afterCalls: number;
}

/** The numbers each swap in `history` moved, replayed from the board it started with. */
function swapLogOf(history: LayoutHistory): YourSwap[] {
  const board = [...history.initial];
  return history.swaps.map(({ a, b, afterCalls }) => {
    const numbers: [number, number] = [board[a] as number, board[b] as number];
    [board[a], board[b]] = [board[b], board[a]];
    return { numbers, afterCalls };
  });
}

/** A board history taken now, after `callsMade` calls (see LayoutHistory.fromCalls). */
function startedHistory(layout: readonly (number | null)[], callsMade: number): LayoutHistory {
  return callsMade > 0 ? { initial: [...layout], swaps: [], fromCalls: callsMade } : { initial: [...layout], swaps: [] };
}

function timerKey(roomCode: string, userId: string) {
  return `${roomCode}:${userId}`;
}

/** An integer on this room's board: 1-25, or 1-36 on a 6x6 board (rejects strings, fractions, NaN). */
function isBoardNumber(party: PartyState, n: unknown): n is number {
  return Number.isInteger(n) && (n as number) >= NUMBERS_MIN && (n as number) <= boardSpec(boardSizeOf(party.settings)).max;
}

/** A board still to arrange, sized for this room. */
function emptyLayout(party: PartyState): (number | null)[] {
  return Array.from({ length: boardSpec(boardSizeOf(party.settings)).cells }, () => null);
}

/**
 * Why a call from someone whose turn it isn't was too late, when it was: the
 * turn they tapped in was already auto-called for them (the client only
 * offers taps on your own turn, so a tap that lands off-turn raced that).
 */
function lateCallError(party: PartyState, userId: string): string | null {
  const recent = party.calls.slice(-party.turnOrder.length);
  const mine = [...recent].reverse().find((c) => c.byUserId === userId);
  return mine?.auto ? `Too late: your time ran out and ${mine.number} was called for you.` : null;
}

/**
 * recordGame saves in the background and logs its own disk errors; this
 * guard is a backstop so nothing there can ever take a game, or the process,
 * down with it. Guests and bots have no account, so nothing is ever written
 * for them, and a practice game (any bot seated) only counts toward each
 * account's record against bots, never its history.
 */
function safeRecordGame(party: PartyState, player: PlayerState, won: boolean, quit = false): void {
  if (isGuestSeat(player) || isBotSeat(player)) return;
  // On the server a practice game only adds to the player's record against bots (see profile/game.result).
  recordGame?.(party, player, won, quit);
}

/** Saves one account's result: what `safeRecordGame` hands on. */
export type GameRecorder = (party: PartyState, player: PlayerState, won: boolean, quit: boolean) => void;

/**
 * Where results go. The engine imports no store, so it runs in a browser too:
 * the server plugs in its user store at load (server/src/game/engine.ports.ts),
 * like `setGodModeCheck`. Until then nothing is recorded.
 */
let recordGame: GameRecorder | null = null;

export function setGameRecorder(recorder: GameRecorder | null): void {
  recordGame = recorder;
}

/**
 * The avatar a seat shows. Plugged in by the server at load, like
 * `setGameRecorder`; until then no seat has one.
 */
let avatarOf: ((player: PlayerState) => PublicAvatar | null) | null = null;

export function setSeatAvatarSource(source: ((player: PlayerState) => PublicAvatar | null) | null): void {
  avatarOf = source;
}

/** Timer callbacks run outside any request, so anything they throw would be an uncaught exception. */
function guardTimer(label: string, fn: () => void): () => void {
  return () => {
    try {
      fn();
    } catch (err) {
      console.error(`[game] ${label} timer failed:`, err);
    }
  };
}

function emitNotice(roomCode: string, message: string, userIds: string[] | null = null): void {
  if (noticeListener) callSafely('notice', () => noticeListener!(roomCode, message, userIds));
}

function notifyRemoved(roomCode: string, userId: string, reason: RemovalReason): void {
  if (playerRemovedListener) callSafely('playerRemoved', () => playerRemovedListener!(roomCode, userId, reason));
  for (const o of [...observers]) if (o.playerRemoved) callSafely('playerRemoved', () => o.playerRemoved!(roomCode, userId, reason));
}

/** A seat held on a guest pass. The id prefix is checked too, so a seat can never be treated as an account by mistake. */
export function isGuestSeat(player: PlayerState): boolean {
  return player.guest || isGuestId(player.userId);
}

/** A seat played by a practice bot. The id prefix is checked too, like guests. */
export function isBotSeat(player: PlayerState): boolean {
  return player.bot !== null || isBotId(player.userId);
}

/** A game with any bot seat (quit or kicked bots included) is practice: no history for anyone. */
export function isPracticeGame(party: PartyState): boolean {
  return [...party.players.values()].some(isBotSeat);
}

/** Who may hold the host role: a real account still in the game. Never a guest or a bot. */
export function canHost(player: PlayerState): boolean {
  return !player.quit && !isGuestSeat(player) && !isBotSeat(player);
}

export interface JoinOptions {
  /** Joining on a guest pass. */
  guest?: boolean;
  /** A practice bot of this level takes the seat (see `addBot`). */
  bot?: BotLevel;
  /** Guests: the hashed device id of their browser (see guest.identity's `deviceKey`). */
  deviceKey?: string | null;
}

/** Adds to a kicked list, forgetting the oldest entry past MAX_KICKED_GUESTS (a snapshot holds no more). */
function remember(list: Set<string>, value: string): void {
  list.delete(value);
  list.add(value);
  for (const oldest of list) {
    if (list.size <= MAX_KICKED_GUESTS) break;
    list.delete(oldest);
  }
}

/** Whether `userId` runs this room. Nobody does once the host left a room with only guests (see `handOffHost`). */
function isHost(party: PartyState, userId: string): boolean {
  return !party.hostLeft && userId !== '' && party.adminUserId === userId;
}

/** Why the host's Start would be refused right now (apart from who asks), or null. Auto-start runs the same checks. */
function startBlock(party: PartyState): string | null {
  if (party.status !== 'setup') return 'The game has already started.';
  if (party.players.size < MIN_PLAYERS) return `Need at least ${MIN_PLAYERS} players.`;
  if ([...party.players.values()].some((p) => !p.ready)) return 'All players must be ready first.';
  return teamsStartBlock(party);
}

/** What an auto-start countdown was started for: the seats (in order) and the settings. */
function autoStartKey(party: PartyState): string {
  return JSON.stringify([[...party.players.keys()], party.settings.turnSeconds, party.settings.botSpeed, seriesSettingOf(party.series), boardSizeOf(party.settings), isSpeed(party.settings), teamsKey(party), isBlind(party.settings), patternOf(party.settings)]);
}

/** A person (account or guest) still in the room, quit or not (quit players still watch the results). */
function isHuman(player: PlayerState): boolean {
  return !isBotSeat(player);
}

/** A person (account or guest) still in the game: not a bot, not quit. */
function isActiveHuman(player: PlayerState): boolean {
  return !player.quit && !isBotSeat(player);
}

/** A person did something in the room (bots and heartbeats don't count). */
function touchActivity(party: PartyState, userId: string): void {
  const player = party.players.get(userId);
  if (!player || !isBotSeat(player)) party.lastHumanActivityAt = Date.now();
}

/** Whether `name` clashes with a seat's name (case and spacing ignored), other than `exceptUserId`'s. */
function nameTaken(party: PartyState, name: string, exceptUserId?: string): boolean {
  return [...party.players.values()].some((p) => p.userId !== exceptUserId && sameDisplayName(p.displayName, name));
}

/** `name` if free, else "name (2)", "name (3)"... */
function freeName(party: PartyState, name: string, exceptUserId?: string): string {
  if (!nameTaken(party, name, exceptUserId)) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!nameTaken(party, candidate, exceptUserId)) return candidate;
  }
}

/**
 * Is any person (not a bot) still in the game (not quit) connected right
 * now? Quit spectators don't count, and neither do bots: they are always
 * "connected", so counting them would keep an empty room alive forever.
 */
function anyLivePlayerConnected(party: PartyState): boolean {
  return [...party.players.values()].some((p) => !p.quit && p.connected && !isBotSeat(p));
}

/** The lowest free "Bot N" name in this room, also clear of `reserved` (a name about to be taken). */
function nextBotName(party: PartyState, reserved?: string): string {
  for (let n = 1; ; n++) {
    const name = `Bot ${n}`;
    if (reserved !== undefined && sameDisplayName(name, reserved)) continue;
    if (!nameTaken(party, name)) return name;
  }
}

/**
 * An account takes a seat under its own name: it can't pick another, and a
 * guest must not be able to pass as it. Whoever already shows that name is
 * told apart instead: a guest seat becomes "<name> (guest)" (and hears why),
 * a bot moves to the next free "Bot N", and an earlier account keeps its
 * name while this one gets "<name> (2)". Returns the name for the new seat.
 */
function settleAccountName(party: PartyState, displayName: string): string {
  for (const seat of [...party.players.values()]) {
    if (!sameDisplayName(seat.displayName, displayName)) continue;
    if (isGuestSeat(seat)) {
      const renamed = freeName(party, `${seat.displayName} (guest)`, seat.userId);
      seat.displayName = renamed;
      emitNotice(
        party.roomCode,
        `${displayName} joined with an account under the same name, so you show as "${renamed}" in this room.`,
        [seat.userId]
      );
    } else if (isBotSeat(seat)) {
      seat.displayName = nextBotName(party, displayName);
    }
  }
  return freeName(party, displayName);
}

/**
 * The seat name for a guest taking a new seat under its pass name. A guest
 * can't show a name another guest or a bot already shows, so it can't pass
 * as them. A clash with accounts only is a pass that was fine when minted (an
 * account took the name since, and the guest's seat lapsed in setup): that
 * guest gets "<name> (guest)" instead of being locked out of its own room.
 * A fresh pass under a taken name is refused at minting (HTTP 409) anyway.
 */
function guestNameFor(party: PartyState, displayName: string): string {
  const clashes = [...party.players.values()].filter((p) => sameDisplayName(p.displayName, displayName));
  if (clashes.length === 0) return displayName;
  if (clashes.some((p) => isGuestSeat(p) || isBotSeat(p))) throw new GameError(GUEST_NAME_TAKEN_ERROR);
  return freeName(party, `${displayName} (guest)`);
}

/**
 * Says whether an account holds God mode. Off for everyone until the god-mode
 * module installs the real check (reading the user store) at load, so the
 * engine, and any test that drives it alone, needs nothing from that feature.
 */
let holdsGodMode: (userId: string) => boolean = () => false;

export function setGodModeCheck(check: (userId: string) => boolean): void {
  holdsGodMode = check;
}

/**
 * Computes a holder's suggestion. Installed by the god-mode module at load,
 * like `setGodModeCheck`, so the engine needs nothing from that feature; until
 * then nobody gets one.
 */
let suggestFor: ((party: PartyState, userId: string) => YourSuggestion) | null = null;

export function setGodSuggestProvider(provider: ((party: PartyState, userId: string) => YourSuggestion) | null): void {
  suggestFor = provider;
}

export const gameEngine = {
  createParty(
    adminUserId: string,
    adminDisplayName: string,
    adminRole: Role,
    maxPlayers: number = MAX_PLAYERS
  ): PartyState {
    // Any account can host (Among Us style): whoever creates the room is its host. Never a guest.
    if (isGuestId(adminUserId)) throw new GameError(GUEST_CREATE_ERROR);
    this.assertNotInOtherParty(adminUserId);
    this.leaveFinishedParties(adminUserId);
    const requested = Number.isInteger(maxPlayers) ? maxPlayers : MAX_PLAYERS;
    const clamped = Math.min(Math.max(requested, MIN_PLAYERS), MAX_PLAYERS);
    const party = partyStore.create(adminUserId, clamped);
    this.joinParty(party.roomCode, adminUserId, adminDisplayName, adminRole);
    return party;
  },

  joinParty(roomCode: string, userId: string, displayName: string, role: Role, options: JoinOptions = {}): PartyState {
    // A bot id always gets a bot seat, like a guest id always gets a guest seat.
    const botLevel: BotLevel | null = options.bot ?? (isBotId(userId) ? 'normal' : null);
    const guest = botLevel === null && (options.guest === true || isGuestId(userId));
    const party = partyStore.get(roomCode);
    if (!party) throw new GameError(missingRoomError(roomCode));
    this.assertNotInOtherParty(userId, party.roomCode);
    const existing = party.players.get(userId);
    if (party.status !== 'setup' && !existing) throw new GameError(JOIN_ERROR);
    // A seat that quit or was kicked mid-game stays out until the game ends
    // (finished, or the host restarts or ends it back to setup). Same rule
    // as party:rejoin.
    if (existing?.quit && party.status === 'in_progress') throw new GameError(QUIT_REJOIN_ERROR);
    // A guest the host kicked stays out of this room for good: by its pass
    // and by its browser, so a fresh pass from the same browser can't sneak back.
    if (guest && this.isKickedGuest(party, userId, options.deviceKey ?? null)) throw new GameError(GUEST_KICKED_ERROR);
    if (!existing && party.players.size >= party.maxPlayers) throw new GameError(JOIN_ERROR);
    let guestSeatName = displayName;
    if (!existing && guest) {
      if (isBotStyleName(displayName)) throw new GameError(GUEST_BOT_NAME_ERROR);
      guestSeatName = guestNameFor(party, displayName);
    }
    this.leaveFinishedParties(userId, party.roomCode);
    if (existing) {
      this.markPresent(party, existing);
      touchActivity(party, userId);
      return party;
    }
    const seatName = guest ? guestSeatName : botLevel !== null ? displayName : settleAccountName(party, displayName);
    const player: PlayerState = {
      userId,
      displayName: seatName,
      role,
      layout: emptyLayout(party),
      ready: false,
      connected: true,
      disconnectedAt: null,
      lastSeenAt: Date.now(),
      linesCompleted: 0,
      quit: false,
      away: false,
      guest,
      bot: botLevel === null ? null : { level: botLevel },
      deviceKey: guest ? (options.deviceKey ?? null) : null,
    };
    // In a teams room a new seat (a bot too) evens up the teams.
    if (party.teams === true) player.team = smallerTeam(party.players.values());
    party.players.set(userId, player);
    if (guest && seatName !== displayName) {
      emitNotice(
        party.roomCode,
        `Someone with an account here already uses "${displayName}", so you show as "${seatName}" in this room.`,
        [userId]
      );
    }
    touchActivity(party, userId);
    return party;
  },

  /** Whether the host kicked this guest (by pass id, or by browser) out of this room. */
  isKickedGuest(party: PartyState, guestId: string, deviceKey: string | null): boolean {
    return party.kickedGuests.guestIds.has(guestId) || (deviceKey !== null && party.kickedGuests.deviceKeys.has(deviceKey));
  },

  /**
   * The host seats a practice bot of `level` (setup only, within the seat
   * cap). The bot service then plays it: it arranges its board, readies up
   * and calls on its turns through the same engine calls a player's socket
   * uses. Refused when every pool bot is busy, with the pool's message.
   * Returns the bot's user id.
   */
  addBot(roomCode: string, requesterUserId: string, level: BotLevel): { party: PartyState; botUserId: string } {
    const party = this.requireParty(roomCode);
    refuseInDaily(party);
    if (!isHost(party, requesterUserId)) throw new GameError(BOT_HOST_ONLY_ERROR);
    if (party.status !== 'setup') throw new GameError(BOT_SETUP_ONLY_ERROR);
    if (!isBotLevel(level)) throw new GameError(BOT_LEVEL_ERROR);
    if (party.players.size >= party.maxPlayers) throw new GameError(BOT_ROOM_FULL_ERROR);
    if (!botDriver) throw new GameError(BOT_UNAVAILABLE_ERROR);
    botDriver.assertCapacity();
    touchActivity(party, requesterUserId);
    const botUserId = newBotId();
    this.joinParty(party.roomCode, botUserId, nextBotName(party), 'player', { bot: level });
    try {
      botDriver.attach(party.roomCode, botUserId, level);
    } catch (err) {
      party.players.delete(botUserId);
      throw err;
    }
    return { party, botUserId };
  },

  /**
   * The daily service seats one of the day's bots in a daily room it just
   * made (`party.daily` set, room in setup). Same as `addBot`, without the
   * host-controls lock: the seat goes on `party.daily.bots` before a bot is
   * attached, so the bot service can find its seeded board. Returns its id.
   */
  seatDailyBot(party: PartyState, seat: number, level: BotLevel, displayName: string): string {
    const daily = party.daily;
    if (!daily || party.status !== 'setup') throw new GameError(BOT_SETUP_ONLY_ERROR);
    if (party.players.size >= party.maxPlayers) throw new GameError(BOT_ROOM_FULL_ERROR);
    if (!botDriver) throw new GameError(BOT_UNAVAILABLE_ERROR);
    botDriver.assertCapacity();
    const botUserId = newBotId();
    this.joinParty(party.roomCode, botUserId, displayName, 'player', { bot: level });
    daily.bots.push({ userId: botUserId, seat, level });
    try {
      botDriver.attach(party.roomCode, botUserId, level);
    } catch (err) {
      party.players.delete(botUserId);
      daily.bots = daily.bots.filter((b) => b.userId !== botUserId);
      throw err;
    }
    return botUserId;
  },

  /**
   * The host changes the room settings (turn limit, bot pace, hints, board
   * size, Speed, Blind mode, series), in setup only. While Speed is on the turn limit and
   * bot pace are locked (they keep their earlier values for when it goes off). A new board size clears every board in the
   * room and un-readies everyone: their boards no longer fit. A new pattern
   * un-readies everyone too, but keeps their boards: bots re-arrange for the
   * new shape, so people get the chance as well.
   * The series can only change between series (see party/series.ts); a new
   * choice starts a fresh series, or turns series play off.
   * `patch` comes straight from the socket: unknown values are refused with
   * a GameError. Everyone else in the room hears what changed (`party:notice`).
   * The settings stay for Play again and End game.
   */
  updateSettings(roomCode: string, requesterUserId: string, patch: unknown): PartyState {
    const party = this.requireParty(roomCode);
    refuseInDaily(party);
    if (!isHost(party, requesterUserId)) throw new GameError(SETTINGS_HOST_ONLY_ERROR);
    if (party.status !== 'setup') throw new GameError(SETTINGS_SETUP_ONLY_ERROR);
    const input = typeof patch === 'object' && patch !== null && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
    const teamsChange = parseTeamsPatch(input, (message) => new GameError(message));
    if (teamsChange) return this.updateTeams(party, requesterUserId, teamsChange);
    const { series: rawSeries, ...rest } = input;
    if (rawSeries !== undefined && !isSeriesSetting(rawSeries)) throw new GameError(SERIES_SETTING_ERROR);
    const seriesBefore = seriesSettingOf(party.series);
    const seriesChange = rawSeries !== undefined && rawSeries !== seriesBefore;
    // The series is chosen between series only: before its first game is counted, or once it's won.
    if (seriesChange && !canChangeSeries(party.series)) throw new GameError(SERIES_LOCKED_ERROR);
    const others =
      rest['turnSeconds'] !== undefined ||
      rest['botSpeed'] !== undefined ||
      rest['hints'] !== undefined ||
      rest['boardSize'] !== undefined ||
      rest['speed'] !== undefined ||
      rest['blind'] !== undefined ||
      rest['pattern'] !== undefined;
    const changes = others || rawSeries === undefined ? parseSettingsPatch(rest, (message) => new GameError(message)) : {};
    // A mode that forbids hints (see PartyState.hintsLocked) keeps them off.
    if (party.hintsLocked === true && changes.hints !== undefined && changes.hints !== 'off') throw new GameError(HINTS_LOCKED_ERROR);
    const before = party.settings;
    assertSpeedLock(before, changes, (message) => new GameError(message));
    party.settings = applySettingsPatch(before, changes);
    if (boardSizeOf(before) !== boardSizeOf(party.settings)) {
      for (const player of party.players.values()) {
        player.layout = emptyLayout(party);
        player.ready = false;
      }
    } else if (patternOf(before) !== patternOf(party.settings)) {
      for (const player of party.players.values()) player.ready = false;
    }
    if (seriesChange) party.series = newSeries(rawSeries);
    touchActivity(party, requesterUserId);
    const hostName = party.players.get(requesterUserId)?.displayName ?? 'The host';
    // Bot speed only matters once a bot is seated: a room of people isn't told about it.
    const hasBot = [...party.players.values()].some((p) => !isHuman(p));
    const told = hasBot ? party.settings : { ...party.settings, botSpeed: before.botSpeed };
    const message = describeSettingsChange(hostName, before, told, seriesChange ? [describeSeriesSetting(rawSeries)] : []);
    const otherIds = [...party.players.values()].filter((p) => p.userId !== requesterUserId && isHuman(p)).map((p) => p.userId);
    if (message && otherIds.length > 0) emitNotice(party.roomCode, message, otherIds);
    return party;
  },

  /**
   * One teams change from `updateSettings` (the host, in setup, already
   * checked): on/off, a shuffle, or one seat moved. Everyone else hears it.
   * See party/teams.ts and the contract on PublicPartyState.
   */
  updateTeams(party: PartyState, requesterUserId: string, change: TeamsChange): PartyState {
    if (change.kind === 'set') {
      if (change.on === (party.teams === true)) return party;
      setTeams(party, change.on);
    } else {
      if (party.teams !== true) throw new GameError(TEAMS_OFF_ERROR);
      if (change.kind === 'shuffle') {
        shuffleTeams(party, shuffle);
      } else {
        const seat = party.players.get(change.userId);
        if (!seat) throw new GameError(TEAM_MOVE_ERROR);
        if (seat.team === change.team) return party;
        seat.team = change.team;
      }
    }
    touchActivity(party, requesterUserId);
    const hostName = party.players.get(requesterUserId)?.displayName ?? 'The host';
    const otherIds = [...party.players.values()].filter((p) => p.userId !== requesterUserId && isHuman(p)).map((p) => p.userId);
    if (otherIds.length > 0) emitNotice(party.roomCode, describeTeamsChange(hostName, change, party), otherIds);
    return party;
  },

  /**
   * Make host: the host hands the role to another seated account, in setup,
   * mid-game or on the results screen. The target must be here and still
   * playing: never a guest, a bot, someone who quit or was kicked, or an
   * away player (see `hostTransferBlock`). The old host stays as a player.
   * Everyone hears "Ben made Maya the host." The new host has every host
   * power at once; the room snapshot picks the change up on its next flush.
   */
  transferHost(roomCode: string, requesterUserId: string, targetUserId: unknown): PartyState {
    const party = this.requireParty(roomCode);
    if (!isHost(party, requesterUserId)) throw new GameError(TRANSFER_HOST_ONLY_ERROR);
    if (targetUserId === requesterUserId) throw new GameError(TRANSFER_SELF_ERROR);
    const target = typeof targetUserId === 'string' ? party.players.get(targetUserId) : undefined;
    if (!target) throw new GameError(TRANSFER_MISSING_ERROR);
    const blocked = hostTransferBlock(target);
    if (blocked) throw new GameError(blocked);
    const fromName = party.players.get(requesterUserId)?.displayName ?? 'The host';
    party.adminUserId = target.userId;
    touchActivity(party, requesterUserId);
    emitNotice(party.roomCode, describeHostTransfer(fromName, target.displayName));
    return party;
  },

  /**
   * Close party: the host removes the room for everyone, in any phase. A
   * game in progress just stops: no winner, and nothing is written to
   * anyone's stats, history or leaderboard (a loss already recorded for an
   * earlier quit stays). Bots are released through `partyClosed`, the code
   * is remembered as closed for 2 hours or until the server restarts
   * (`partyStore.markClosed`), and the snapshot is
   * deleted on the next flush. Guest passes for the room stop working with
   * it, since a pass only fits a room that still exists.
   */
  closeByHost(roomCode: string, requesterUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (!isHost(party, requesterUserId)) throw new GameError(CLOSE_HOST_ONLY_ERROR);
    const displayName = party.players.get(requesterUserId)?.displayName ?? 'The host';
    partyStore.markClosed(party.roomCode, requesterUserId, displayName);
    this.closeParty(party, { userId: requesterUserId, displayName });
    return party;
  },

  setLayout(roomCode: string, userId: string, layout: (number | null)[]): PartyState {
    const party = this.requireParty(roomCode);
    const player = this.requirePlayer(party, userId);
    if (party.status !== 'setup') throw new GameError('Board is locked once the game has started.');
    if (player.ready) throw new GameError('Un-ready before changing your board.');
    const size = boardSizeOf(party.settings);
    if (!isFullBoard(layout, size)) {
      throw new GameError(`Board must contain each number 1-${boardSpec(size).max} exactly once.`);
    }
    player.layout = layout;
    touchActivity(party, userId);
    return party;
  },

  randomizeLayout(roomCode: string, userId: string): PartyState {
    const party = this.requireParty(roomCode);
    const player = this.requirePlayer(party, userId);
    if (party.status !== 'setup') throw new GameError('Board is locked once the game has started.');
    if (player.ready) throw new GameError('Un-ready before reshuffling.');
    player.layout = randomFullLayout(boardSizeOf(party.settings));
    touchActivity(party, userId);
    return party;
  },

  setReady(roomCode: string, userId: string): PartyState {
    const party = this.requireParty(roomCode);
    const player = this.requirePlayer(party, userId);
    if (party.status !== 'setup') throw new GameError('The game has already started.');
    const filled = player.layout.filter((n) => n !== null);
    if (filled.length !== boardSpec(boardSizeOf(party.settings)).cells) throw new GameError('Fill every cell before marking ready.');
    player.ready = true;
    touchActivity(party, userId);
    return party;
  },

  /** Lets a player back out of "ready" to rearrange their board before the game starts. */
  unsetReady(roomCode: string, userId: string): PartyState {
    const party = this.requireParty(roomCode);
    const player = this.requirePlayer(party, userId);
    if (party.status !== 'setup') throw new GameError('The game has already started.');
    player.ready = false;
    touchActivity(party, userId);
    return party;
  },

  startGame(roomCode: string, requesterUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (!isHost(party, requesterUserId)) throw new GameError('Only the admin can start the game.');
    touchActivity(party, requesterUserId);
    const blocked = startBlock(party);
    if (blocked) throw new GameError(blocked);

    this.clearAutoStart(party.roomCode);
    // The first game after a won series starts a fresh one of the same length: the crown comes off here.
    if (party.series && isSeriesOver(party.series)) party.series = newSeries(seriesSettingOf(party.series));
    // A daily plays in the day's turn order, the same for everyone.
    // A teams game alternates teams (see party/teams.ts).
    party.turnOrder = party.daily
      ? party.daily.order.filter((id) => party.players.has(id))
      : party.teams === true
        ? teamTurnOrder(party, shuffle)
        : shuffle([...party.players.keys()]);
    party.currentTurnIndex = 0;
    party.status = 'in_progress';
    // The swap power and suggestions start off in every game (see godmode/godMode.ts), and every player has all their hints.
    for (const player of party.players.values()) {
      delete player.godModeOn;
      delete player.godSuggestOn;
      delete player.hintsUsed;
      delete player.hintCache;
      player.layoutHistory = { initial: [...player.layout], swaps: [] };
    }
    this.scheduleTurnTimer(party);
    if (party.daily) tellDaily('start', (h) => h.started(party));
    return party;
  },

  /**
   * Wait: the host stops the auto-start countdown for this setup round and
   * will press Start by hand. Play again and End game (`resetToSetup`)
   * clear it, so the next round counts down again.
   */
  holdAutoStart(roomCode: string, requesterUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (!isHost(party, requesterUserId)) throw new GameError(AUTO_START_HOST_ONLY_ERROR);
    if (party.status !== 'setup') throw new GameError(AUTO_START_SETUP_ONLY_ERROR);
    party.autoStartHeld = true;
    touchActivity(party, requesterUserId);
    this.clearAutoStart(party.roomCode);
    return party;
  },

  /**
   * Runs on every state change, before it is broadcast: starts the
   * auto-start countdown when the room could start (the host's Start checks,
   * see `startBlock`), the host didn't press Wait, and a person is connected
   * to see it. Stops it the moment that no longer holds; a change of seats
   * or settings starts it again from the full time. When it fires it starts
   * the game exactly like the host's Start (`startGame` as the host, then a
   * broadcast). A refused start does nothing and waits for the next change.
   */
  syncAutoStart(party: PartyState): void {
    const roomCode = party.roomCode;
    const eligible =
      partyStore.get(roomCode) === party &&
      !party.autoStartHeld &&
      isHost(party, party.adminUserId) &&
      startBlock(party) === null &&
      anyLivePlayerConnected(party);
    if (!eligible) {
      this.clearAutoStart(roomCode);
      return;
    }
    const key = autoStartKey(party);
    if (autoStarts.get(roomCode)?.key === key) return;
    this.clearAutoStart(roomCode);
    const delayMs = timing.autoStartMs;
    const timer = setTimeout(guardTimer('autoStart', () => {
      if (autoStarts.get(roomCode)?.timer !== timer) return;
      autoStarts.delete(roomCode);
      if (partyStore.get(roomCode) !== party) return;
      try {
        this.startGame(roomCode, party.adminUserId);
      } catch (err) {
        // Something changed without a broadcast. Tell everyone the real
        // state: that drops the countdown, or starts a fresh one if it holds.
        console.warn(`[game] auto-start refused in ${roomCode}:`, (err as Error).message);
        emitStateChange(party);
        return;
      }
      emitStateChange(party);
    }), delayMs);
    autoStarts.set(roomCode, { timer, at: Date.now() + delayMs, key });
  },

  /** Stops a room's auto-start countdown, if one is running. */
  clearAutoStart(roomCode: string): void {
    const running = autoStarts.get(roomCode);
    if (!running) return;
    clearTimeout(running.timer);
    autoStarts.delete(roomCode);
  },

  /** When the room's auto-start countdown fires (epoch ms), or null. */
  autoStartAt(roomCode: string): number | null {
    return autoStarts.get(roomCode)?.at ?? null;
  },

  /** Resets a finished game back to setup so the same party/room can play another round. */
  restartGame(roomCode: string, requesterUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (party.status !== 'finished') throw new GameError('Game is not finished yet.');
    refuseInDaily(party);
    if (!isHost(party, requesterUserId)) throw new GameError('Only the admin can start a new game.');

    this.resetToSetup(party, 'restart');
    return party;
  },

  /**
   * The host stops a game in progress: no winner, no game history for anyone
   * (losses already written by earlier quits stay), and the room goes back to
   * setup exactly as `restartGame` leaves it. Quit, disconnected and away
   * non-host players are dropped with reason 'ended', same rule as restart:
   * otherwise they'd sit unready in setup and block Start.
   */
  endGame(roomCode: string, requesterUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (party.status !== 'in_progress') throw new GameError('There is no game in progress to end.');
    refuseInDaily(party);
    if (!isHost(party, requesterUserId)) throw new GameError('Only the host can end the game.');

    this.resetToSetup(party, 'ended');
    return party;
  },

  /** Shared by restart and end game: stops every game timer, clears the round, and drops anyone who'd block the next Start. */
  resetToSetup(party: PartyState, reason: RemovalReason): void {
    this.clearTurnTimer(party.roomCode);
    this.clearAbandonTimer(party.roomCode);
    party.status = 'setup';
    // A new setup round: auto-start is back on even if the host held the last one.
    delete party.autoStartHeld;
    party.turnOrder = [];
    party.currentTurnIndex = 0;
    party.calledNumbers = [];
    party.calls = [];
    party.winnerUserIds = [];
    delete party.finisherUserIds;
    party.finishedAt = null;
    party.lastHumanActivityAt = Date.now();
    // Anyone who quit, was kicked, or isn't connected (away included) would
    // otherwise linger as an unready ghost and block Start forever. A player
    // whose heartbeat has gone stale counts as disconnected too, even if the
    // watchdog hasn't flipped them yet (it skips finished parties). The host
    // always stays. Bots stay for the next round at the same level (a kicked
    // bot quit, so it goes); see `rejoinBots`.
    const now = Date.now();
    for (const player of [...party.players.values()]) {
      if (player.userId === party.adminUserId) continue;
      if (isBotSeat(player) && !player.quit) continue;
      const stale = now - player.lastSeenAt > timing.heartbeatTimeoutMs;
      if (player.quit || !player.connected || stale) {
        this.clearDisconnectTimer(party.roomCode, player.userId);
        party.players.delete(player.userId);
        notifyRemoved(party.roomCode, player.userId, reason);
      }
    }
    for (const player of party.players.values()) {
      player.layout = emptyLayout(party);
      player.ready = false;
      player.linesCompleted = 0;
      player.quit = false;
      player.away = false;
      delete player.godModeOn;
      delete player.godSuggestOn;
      delete player.hintsUsed;
      delete player.hintCache;
      delete player.layoutHistory;
    }
    this.rejoinBots(party, reason);
  },

  /**
   * Back in setup, every bot seat needs a bot playing it: a finished game's
   * bots stopped and gave their pool slots back. A seat whose bot can't be
   * restarted (pool full, no bot service) leaves the room like a dropped
   * player, so it never blocks Start.
   */
  rejoinBots(party: PartyState, reason: RemovalReason): void {
    for (const player of [...party.players.values()]) {
      if (!player.bot) continue;
      if (botDriver?.isPlaying(party.roomCode, player.userId)) continue;
      try {
        if (!botDriver) throw new GameError(BOT_UNAVAILABLE_ERROR);
        botDriver.assertCapacity();
        botDriver.attach(party.roomCode, player.userId, player.bot.level);
      } catch (err) {
        console.warn(`[game] bot ${player.userId} could not stay in ${party.roomCode}:`, (err as Error).message);
        if (party.players.delete(player.userId)) {
          notifyRemoved(party.roomCode, player.userId, reason);
          emitNotice(
            party.roomCode,
            `${player.displayName} couldn't stay: practice bots are busy right now. Add one again later.`,
            null
          );
        }
      }
    }
  },

  /** Resolves a called number: marks it, recomputes lines, checks for a winner, advances turn. */
  callNumber(roomCode: string, callerUserId: string, number: number): PartyState {
    const party = this.requireParty(roomCode);
    const caller = party.players.get(callerUserId);
    if (party.status === 'finished' && caller) throw new GameError(GAME_ALREADY_OVER_ERROR);
    if (party.status !== 'in_progress') throw new GameError('Game is not in progress.');
    const currentTurnUserId = party.turnOrder[party.currentTurnIndex];
    if (!caller || caller.quit) throw new GameError('You are not in this game.');
    if (currentTurnUserId !== callerUserId) throw new GameError(lateCallError(party, callerUserId) ?? 'Not your turn.');
    if (!isBoardNumber(party, number)) throw new GameError('Number out of range.');
    if (party.calledNumbers.includes(number)) throw new GameError('That number was already called.');

    this.resolveCall(party, number, callerUserId, false);
    return party;
  },

  /**
   * Leaves a game in progress by choice. The player stays visible in the
   * room (their board and history up to this point are kept) but drops out
   * of the turn order and is recorded as a loss immediately — quitting
   * doesn't wait on how the game eventually ends for whoever's left.
   */
  quitGame(roomCode: string, userId: string): PartyState {
    const party = this.requireParty(roomCode);
    if (party.status !== 'in_progress') throw new GameError('You can only quit a game that is in progress.');
    const player = this.requirePlayer(party, userId);
    if (player.quit) throw new GameError('You already quit this game.');

    this.forceQuit(party, userId);
    return party;
  },

  /**
   * Lets whoever created the party (the host) remove any other player —
   * useful when someone stops responding. In setup, they're dropped
   * entirely since no boards or history exist yet. Once the game is in
   * progress, being kicked has exactly the same effect as quitting
   * yourself: an immediate loss, dropped from the turn order, everyone
   * else keeps playing. The host can never kick themselves.
   */
  kickPlayer(roomCode: string, requesterUserId: string, targetUserId: string): PartyState {
    const party = this.requireParty(roomCode);
    refuseInDaily(party);
    if (!isHost(party, requesterUserId)) throw new GameError('Only the host can remove players.');
    if (targetUserId === requesterUserId) throw new GameError('You cannot kick yourself.');
    const player = this.requirePlayer(party, targetUserId);
    // Only a kick that goes through counts: a refused one (results screen,
    // target already quit) neither bans a guest nor counts as activity.
    const accept = (): void => {
      touchActivity(party, requesterUserId);
      // A kicked guest can't come back: neither this pass nor this browser.
      if (isGuestSeat(player)) {
        remember(party.kickedGuests.guestIds, player.userId);
        if (player.deviceKey) remember(party.kickedGuests.deviceKeys, player.deviceKey);
      }
    };

    if (party.status === 'setup') {
      accept();
      this.clearDisconnectTimer(party.roomCode, targetUserId);
      party.players.delete(targetUserId);
      notifyRemoved(party.roomCode, targetUserId, 'kicked');
      return party;
    }

    if (party.status === 'in_progress') {
      if (player.quit) throw new GameError('That player already left the game.');
      accept();
      this.clearDisconnectTimer(party.roomCode, targetUserId);
      this.forceQuit(party, targetUserId);
      notifyRemoved(party.roomCode, targetUserId, 'kicked');
      return party;
    }

    throw new GameError('There is nobody to remove right now.');
  },

  /**
   * Leaves a party that isn't mid-game (setup, or a finished game's results
   * screen). Nothing is recorded — no game was played. If the host leaves,
   * the next player takes over as host; if nobody is left, the party closes.
   * Leaving a game in progress is `quitGame`, which counts as a loss.
   */
  leaveParty(roomCode: string, userId: string): PartyState {
    const party = this.requireParty(roomCode);
    this.requirePlayer(party, userId);
    if (party.status === 'in_progress') throw new GameError('Use Quit to leave a game in progress.');

    this.clearDisconnectTimer(party.roomCode, userId);
    party.players.delete(userId);
    touchActivity(party, userId);
    if (party.adminUserId === userId) {
      this.handOffHost(party);
    } else if (party.players.size === 0) {
      this.closeParty(party);
    } else if (party.hostLeft && ![...party.players.values()].some((p) => isHuman(p) && isGuestSeat(p))) {
      // A host-less room is kept for its guests; the last one left (a host
      // who quit may still be watching, but it isn't their room any more).
      this.closeParty(party);
    }
    return party;
  },

  /**
   * Leaves every finished party this user is still sitting in (other than
   * `exceptRoomCode`), so moving on to a new room doesn't leave a ghost
   * player behind or strand the host role with someone who's gone.
   * Returns the room codes left.
   */
  leaveFinishedParties(userId: string, exceptRoomCode?: string): string[] {
    const left: string[] = [];
    for (const party of partyStore.all()) {
      if (party.roomCode === exceptRoomCode || party.status !== 'finished') continue;
      if (!party.players.has(userId)) continue;
      this.leaveParty(party.roomCode, userId);
      left.push(party.roomCode);
      if (partyStore.get(party.roomCode) === party) emitStateChange(party);
    }
    return left;
  },

  /** Closes finished parties nobody has restarted for `timing.finishedPartyTtlMs`. Returns how many were closed. */
  sweepFinishedParties(now: number = Date.now()): number {
    let closed = 0;
    for (const party of partyStore.all()) {
      if (party.status !== 'finished' || party.finishedAt === null) continue;
      if (now - party.finishedAt <= timing.finishedPartyTtlMs) continue;
      this.closeParty(party);
      closed += 1;
    }
    return closed;
  },

  /**
   * Sends away the bots of every room that has sat in setup with no person
   * doing anything for `timing.idleSetupBotsMs`, freeing their pool slots.
   * The room stays; the host can add bots again. Returns how many bots left.
   */
  sweepIdleSetupBots(now: number = Date.now()): number {
    let sent = 0;
    for (const party of partyStore.all()) {
      if (party.status !== 'setup' || now - party.lastHumanActivityAt <= timing.idleSetupBotsMs) continue;
      const bots = [...party.players.values()].filter(isBotSeat);
      if (bots.length === 0) continue;
      for (const bot of bots) {
        party.players.delete(bot.userId);
        notifyRemoved(party.roomCode, bot.userId, 'timeout');
        sent += 1;
      }
      const minutes = Math.round(timing.idleSetupBotsMs / 60_000);
      emitNotice(
        party.roomCode,
        `The practice ${bots.length === 1 ? 'bot' : 'bots'} left after ${minutes} minutes with nothing happening. Add a bot again when you're ready.`
      );
      emitStateChange(party);
    }
    return sent;
  },

  /**
   * Marks the game finished: stops the turn clock, starts the idle TTL and
   * writes everyone's history. `finisherUserIds` completed their boards (none
   * for a win by default); in a teams game the winners are their whole teams.
   */
  finishGame(party: PartyState, winnerUserIds: string[], finisherUserIds: string[] = winnerUserIds): void {
    party.winnerUserIds = winnerUserIds;
    party.finisherUserIds = [...finisherUserIds];
    party.status = 'finished';
    party.finishedAt = Date.now();
    this.clearTurnTimer(party.roomCode);
    this.clearAbandonTimer(party.roomCode);
    this.recordGameHistory(party);
    this.recordSeries(party);
    if (party.daily) tellDaily('finish', (h) => h.ended(party, 'finished'));
  },

  /** Counts a finished game towards the room's series, and tells `onSeriesEnded` listeners when it decides it. */
  recordSeries(party: PartyState): void {
    const series = party.series;
    if (!series) return;
    const decided = recordSeriesGame(series, [...party.players.values()], party.winnerUserIds);
    if (!decided) return;
    const result = seriesResult(party.roomCode, series, isPracticeGame(party), party.finishedAt ?? Date.now());
    for (const listener of [...seriesEndedListeners]) callSafely('seriesEnded', () => listener(result));
  },

  /**
   * Among Us style: the room outlives its host. Hands the host role to the
   * earliest-joined player still in the game (Map insertion order),
   * preferring one who's connected. A finished game only hands off to a
   * connected player, since nobody else can press "Play again". Guests and
   * bots are never candidates: the host is always a real account.
   *
   * With no account to take over:
   *  - a game in progress, or a results screen, that a guest is still in
   *    goes on host-less (`hostLeft`, `adminUserId` ''): turns and
   *    auto-calls need no host, and there is no rematch;
   *  - otherwise (setup, or only bots left) the party is closed, which ends
   *    any game in progress with no winner and no history.
   */
  handOffHost(party: PartyState): void {
    const leavingHostId = party.adminUserId;
    const candidates = [...party.players.values()].filter((p) => p.userId !== leavingHostId && canHost(p));
    const nextHost = candidates.find((p) => p.connected) ?? (party.status === 'finished' ? undefined : candidates[0]);
    if (nextHost) {
      party.adminUserId = nextHost.userId;
      return;
    }
    // Mid-game, a guest still playing (away or not) keeps the game going; on
    // the results screen, any guest still connected (quit ones watch too).
    const guests = [...party.players.values()].filter((p) => isHuman(p) && isGuestSeat(p));
    const watched = party.status === 'in_progress' ? guests.some((p) => !p.quit) : guests.some((p) => p.connected);
    if (party.status !== 'setup' && watched) {
      party.adminUserId = '';
      party.hostLeft = true;
      return;
    }
    this.closeParty(party);
  },

  /**
   * Mid-game, an away host still plays but can't run the room (End game,
   * kick), so the role moves to the earliest-joined connected player. The
   * old host keeps their seat. With nobody connected the role stays put
   * until someone reconnects, and then it moves to them. Guests never take
   * it: with only guests connected the away host keeps the role (the game
   * plays on with their turns auto-called; End game and kicks wait for an
   * account to come back).
   */
  migrateHostFromAway(party: PartyState): void {
    if (party.status !== 'in_progress' || party.hostLeft) return;
    const host = party.players.get(party.adminUserId);
    if (host && !host.away) return;
    const nextHost = [...party.players.values()].find((p) => p.userId !== party.adminUserId && canHost(p) && p.connected);
    if (nextHost) party.adminUserId = nextHost.userId;
  },

  /**
   * Removes the party and every timer tied to it, then tells the socket
   * layer. Records nothing: a game in progress ends with no winner.
   * `closedBy` is set only for the host's Close party.
   */
  closeParty(party: PartyState, closedBy: ClosedBy | null = null): void {
    // Idempotent: several paths (host hand-off, timers, the TTL sweep) can reach here for the same party.
    if (partyStore.get(party.roomCode) !== party) return;
    if (party.daily && party.status === 'in_progress') tellDaily('close', (h) => h.ended(party, 'left'));
    this.clearTurnTimer(party.roomCode);
    this.clearAbandonTimer(party.roomCode);
    this.clearAutoStart(party.roomCode);
    for (const userId of party.players.keys()) this.clearDisconnectTimer(party.roomCode, userId);
    partyStore.remove(party.roomCode);
    emitPartyClosed(party.roomCode, closedBy);
  },

  /**
   * Shared by a player quitting themselves and the host kicking someone out
   * of a game in progress. Disconnects never come through here: a lapsed
   * grace makes the player away instead (see `handleDisconnect`).
   */
  forceQuit(party: PartyState, userId: string): void {
    const player = this.requirePlayer(party, userId);
    // Leaving a daily mid-game uses up the attempt: told before the room closes.
    if (party.daily && party.status === 'in_progress' && userId === party.daily.playerId) tellDaily('quit', (h) => h.ended(party, 'left'));
    player.quit = true;
    player.away = false; // away means "still in the game"; a quitter isn't
    const turnUserBefore = party.turnOrder[party.currentTurnIndex];

    const quitIndex = party.turnOrder.indexOf(userId);
    if (quitIndex !== -1) {
      party.turnOrder.splice(quitIndex, 1);
      if (party.turnOrder.length === 0) {
        party.currentTurnIndex = 0;
      } else if (quitIndex < party.currentTurnIndex) {
        party.currentTurnIndex -= 1;
      } else if (quitIndex === party.currentTurnIndex) {
        party.currentTurnIndex = party.currentTurnIndex % party.turnOrder.length;
      }
    }

    safeRecordGame(party, player, false, true);

    // If a quit or kick leaves only one player still in the game (in a teams
    // game, one team), they win by default (even if they're away) — nobody's
    // left to play against.
    const lastSide = party.status === 'in_progress' ? lastSideStanding(party) : null;
    if (lastSide) {
      this.finishGame(party, lastSide, []);
    } else if (party.status === 'in_progress' && party.turnOrder[party.currentTurnIndex] !== turnUserBefore) {
      // Only a new player on turn gets a fresh window: someone else quitting
      // mustn't hand the current player a free extra turn timeout.
      this.scheduleTurnTimer(party);
    }

    if (userId === party.adminUserId) {
      this.handOffHost(party);
    } else if (party.hostLeft && party.status === 'in_progress' && ![...party.players.values()].some(isActiveHuman)) {
      // A host-less game's last person quit: only bots would be left playing.
      this.closeParty(party);
    }
    // The quitter may have been the last one connected: pause the game.
    if (partyStore.get(party.roomCode) === party) this.syncPresence(party);
  },

  /**
   * Shared by a normal call and every auto-call. `byUserId` is whose turn it
   * was; `auto` marks a number the server picked for them. If the called
   * number completes the winning line count (5, or 6 on a 6x6 board) for
   * more than one player at once, all of them
   * are recorded as co-winners rather than picking just one. Away players
   * are checked like everyone else.
   */
  resolveCall(party: PartyState, number: number, byUserId: string, auto: boolean): void {
    party.calledNumbers.push(number);
    party.calls.push({ number, byUserId, auto, at: Date.now() });
    const pattern = patternOf(party.settings);
    for (const player of party.players.values()) {
      player.linesCompleted = progressOn(player.layout, party.calledNumbers, pattern);
    }
    const finishers = [...party.players.values()]
      .filter((p) => !p.quit)
      .filter((p) => hasWonPattern(p.layout, party.calledNumbers, pattern))
      .map((p) => p.userId);
    if (finishers.length > 0) {
      // In a teams game the first teammate to finish wins for the whole team.
      this.finishGame(party, winnersFor(party, finishers), finishers);
      return;
    }
    this.advanceTurn(party);
    this.scheduleTurnTimer(party);
  },

  /**
   * Swaps two numbers on one player's own board mid-game (the swap power, see
   * godmode/godMode.ts, which checks who may). Marks follow the numbers,
   * since a cell is marked exactly when its number was called. A swap never
   * ends the game, even one that completes the board: that board wins on the
   * next call, whoever makes it (auto-calls and bots too), through the usual
   * check in `resolveCall`, co-winners included. So every game ends on a
   * call. Nothing public changes either: the stored `linesCompleted` (which
   * everyone else, bots and hints see) waits for the next call to be
   * recomputed, and only the player's own state (yourLayout, their own line
   * count, their swap log) shows the swap.
   */
  swapOwnCells(party: PartyState, userId: string, a: number, b: number): void {
    if (party.status !== 'in_progress') throw new GameError('Game is not in progress.');
    const player = party.players.get(userId);
    if (!player || player.quit) throw new GameError('You are not in this game.');
    const layout = player.layout;
    // For the player's own swap log only (see `yourSwapLog` in
    // toPublicState; the replay shows the final board). A game restored
    // from a snapshot started its history at the restore.
    player.layoutHistory ??= startedHistory(layout, party.calls.length);
    player.layoutHistory.swaps.push({ a, b, afterCalls: party.calls.length });
    [layout[a], layout[b]] = [layout[b], layout[a]];
  },

  /** Permanently appends this finished game to every remaining participant's player file — anyone who quit early already got their loss recorded at quit time. */
  recordGameHistory(party: PartyState): void {
    const allPlayers = [...party.players.values()];
    const players = allPlayers.filter((p) => !p.quit);
    for (const player of players) safeRecordGame(party, player, party.winnerUserIds.includes(player.userId));
  },

  advanceTurn(party: PartyState): void {
    party.currentTurnIndex = (party.currentTurnIndex + 1) % party.turnOrder.length;
  },

  /**
   * The party this user is currently a live participant in: still in
   * `players`, not quit, and the party hasn't finished. Away players count,
   * so a reconnect resumes their game.
   */
  findLiveParty(userId: string): PartyState | undefined {
    return partyStore.all().find((party) => {
      const player = party.players.get(userId);
      return !!player && !player.quit && party.status !== 'finished';
    });
  },

  /** A user may only be live in one party at a time; rejoining that same room is fine. */
  assertNotInOtherParty(userId: string, roomCode?: string): void {
    const live = this.findLiveParty(userId);
    if (live && live.roomCode !== roomCode?.toUpperCase()) {
      throw new GameError(`You're already in room ${live.roomCode}.`);
    }
  },

  requireParty(roomCode: string): PartyState {
    const party = partyStore.get(roomCode);
    if (!party) throw new GameError(partyStore.closedInfo(roomCode) ? PARTY_CLOSED_ERROR : 'Room not found.');
    return party;
  },

  requirePlayer(party: PartyState, userId: string): PlayerState {
    const player = party.players.get(userId);
    if (!player) throw new GameError('You are not in this party.');
    return player;
  },

  toPublicState(
    party: PartyState,
    forUserId: string
  ): PublicPartyState & {
    yourLayout: (number | null)[];
    yourGodMode?: YourGodMode;
    yourSwapLog?: YourSwap[];
    yourSuggestion?: YourSuggestion;
    yourReplay?: YourReplay;
    yourTeammates?: TeammateBoard[];
  } {
    const inGame = party.status === 'in_progress';
    const players: PublicPlayer[] = [...party.players.values()].map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      role: p.role,
      ready: p.ready,
      connected: p.connected,
      away: p.away,
      // Your own count straight from your board, so a swap shows at once to
      // you alone; it is the stored count in any game without one. In a
      // Blind game anyone else's is null unless you may see it (a teammate's;
      // see party/blind.ts).
      linesCompleted: inGame && p.userId === forUserId ? progressOn(p.layout, party.calledNumbers, patternOf(party.settings)) : linesSeenBy(party, forUserId, p),
      quit: p.quit,
      guest: isGuestSeat(p),
      bot: p.bot ? { level: p.bot.level } : null,
      hintsUsed: p.hintsUsed ?? 0,
      avatar: avatarOf ? avatarOf(p) : null,
      team: p.team ?? null,
    }));
    const you = party.players.get(forUserId);
    // Only a holder seated in a game in progress ever gets this field.
    const holder = inGame && !!you && !you.quit && !isBotSeat(you) && !isGuestSeat(you) && holdsGodMode(forUserId);
    const godMode = holder ? { yourGodMode: { on: you!.godModeOn === true } } : {};
    // ...with the swaps they made this game, once there are any.
    const swaps = holder ? you!.layoutHistory?.swaps : undefined;
    const swapLog = swaps?.length ? { yourSwapLog: swapLogOf(you!.layoutHistory!) } : {};
    // ...and suggestions only when that holder switched them on.
    const suggestion = holder && you!.godSuggestOn === true && suggestFor ? { yourSuggestion: suggestFor(party, forUserId) } : {};
    // Your own board as it ended, once the game is over: for "How it ended".
    // No swaps, even your own. Never anyone else's, and never to a bot (it
    // has no use for it).
    const history = party.status === 'finished' && you && !isBotSeat(you) ? you.layoutHistory : undefined;
    const replay = history
      ? {
          yourReplay: {
            initialLayout: [...you!.layout],
            ...(history.fromCalls ? { fromCalls: history.fromCalls } : {}),
          },
        }
      : {};
    // A teams game: your teammates' boards, never an opponent's (see party/teams.ts).
    const mates = teammateBoards(party, forUserId);
    const teammates = mates.length > 0 ? { yourTeammates: mates } : {};
    return {
      roomCode: party.roomCode,
      adminUserId: party.adminUserId,
      status: party.status,
      maxPlayers: party.maxPlayers,
      settings: { ...party.settings, hints: hintsSettingOf(party) },
      players,
      currentTurnUserId: party.status === 'in_progress' ? party.turnOrder[party.currentTurnIndex] : null,
      calledNumbers: party.calledNumbers,
      calls: party.calls.map((call) => ({ ...call })),
      winnerUserIds: party.winnerUserIds,
      turnEndsAt: party.status === 'in_progress' ? (turnDeadlines.get(party.roomCode) ?? null) : null,
      practice: isPracticeGame(party),
      hostLeft: party.hostLeft,
      autoStartAt: party.status === 'setup' ? this.autoStartAt(party.roomCode) : null,
      autoStartHeld: party.autoStartHeld === true,
      series: publicSeries(party.series, party.players),
      teams: party.teams === true,
      finisherUserIds: [...(party.finisherUserIds ?? party.winnerUserIds)],
      serverNow: Date.now(),
      ...(party.daily ? { daily: { day: party.daily.day, number: party.daily.number, ranked: party.daily.ranked } } : {}),
      yourLayout: you ? you.layout : emptyLayout(party),
      ...godMode,
      ...swapLog,
      ...suggestion,
      ...replay,
      ...teammates,
    };
  },

  clearDisconnectTimer(roomCode: string, userId: string): void {
    const key = timerKey(roomCode, userId);
    const t = disconnectTimers.get(key);
    if (t) {
      clearTimeout(t);
      disconnectTimers.delete(key);
    }
  },

  /**
   * Called when a socket disconnects (or a heartbeat ping goes stale for too
   * long). Starts the grace timer. If it elapses without the player coming
   * back:
   *  - during setup, they're dropped from the room outright (nothing to
   *    preserve yet), and a host's role moves on (see `handOffHost`);
   *  - during a game in progress, they're marked away: they keep their
   *    board and their place in the turn order and can still win, but their
   *    turns are auto-called after `timing.awayTurnDelayMs`. An away host
   *    hands the role to a connected player (see `migrateHostFromAway`).
   *    This never counts as a quit, so it never ends the game by default;
   *  - on a finished game's results screen, a host's role moves on.
   * `onResolved` lets the socket layer broadcast the result.
   */
  handleDisconnect(roomCode: string, userId: string, onResolved: (party: PartyState) => void): void {
    const party = partyStore.get(roomCode);
    if (!party) return;
    const player = party.players.get(userId);
    if (!player || player.away) return; // already away: nothing more to start
    if (isBotSeat(player)) return; // bots have no connection to lose
    player.connected = false;
    player.disconnectedAt = Date.now();
    this.syncPresence(party);
    this.startDisconnectGrace(roomCode, userId, timing.disconnectGraceMs, onResolved);
  },

  /** The grace countdown behind `handleDisconnect` (and a restored room's reconnect window). */
  startDisconnectGrace(roomCode: string, userId: string, graceMs: number, onResolved: (party: PartyState) => void): void {
    const key = timerKey(roomCode, userId);
    this.clearDisconnectTimer(roomCode, userId);
    const timer = setTimeout(guardTimer('disconnect', () => {
      disconnectTimers.delete(key);
      const currentParty = partyStore.get(roomCode);
      if (!currentParty) return;
      const p = currentParty.players.get(userId);
      if (!p || p.connected || p.quit) return; // reconnected, or already left some other way

      if (currentParty.status === 'setup') {
        currentParty.players.delete(userId);
        notifyRemoved(currentParty.roomCode, userId, 'timeout');
        if (currentParty.adminUserId === userId) this.handOffHost(currentParty);
      } else if (currentParty.status === 'in_progress') {
        p.away = true;
        this.syncPresence(currentParty);
        // Their turn right now: the short away delay replaces the rest of the full window.
        if (currentParty.turnOrder[currentParty.currentTurnIndex] === userId) this.scheduleTurnTimer(currentParty);
      } else if (currentParty.adminUserId === userId) {
        this.handOffHost(currentParty);
      }

      // handOffHost may have closed the party; only broadcast one still open.
      if (partyStore.get(roomCode) === currentParty) onResolved(currentParty);
    }), graceMs);
    disconnectTimers.set(key, timer);
  },

  /**
   * Brings back a party rebuilt from a snapshot after a server restart.
   * Nobody is connected yet: players who were away stay away, everyone else
   * gets `timing.restoreGraceMs` to reconnect before the normal lapse rules
   * apply. A game in progress is paused (no turn timer, so nobody's turn is
   * auto-called while the room is empty) and the abandon countdown starts;
   * the first player back resumes it with a fresh turn window.
   */
  restoreParty(party: PartyState): void {
    partyStore.add(party);
    const now = Date.now();
    const broadcast = (p: PartyState) => emitStateChange(p);
    for (const player of party.players.values()) {
      if (isBotSeat(player)) {
        // Always connected; a pool bot picks the seat up again below.
        player.connected = true;
        player.away = false;
        player.lastSeenAt = now;
        player.disconnectedAt = null;
        continue;
      }
      player.connected = false;
      player.lastSeenAt = now;
      player.disconnectedAt = player.away ? null : now;
      if (!player.away && !player.quit) this.startDisconnectGrace(party.roomCode, player.userId, timing.restoreGraceMs, broadcast);
    }
    // Swaps are never saved (they are secret), so a restored game's swap log
    // starts from the board as it was saved, and its replay at that call.
    // A teams game keeps the swaps since the last call (the snapshot set this
    // history already), so teammates still see the board from that call.
    if (party.status !== 'setup') {
      for (const player of party.players.values()) player.layoutHistory ??= startedHistory(player.layout, party.calls.length);
    }
    this.syncPresence(party);
    // The countdown was never saved: a fresh one starts once someone is back to see it.
    this.syncAutoStart(party);
    // A finished game's bots have nothing left to do (they leave on Play again).
    if (party.status === 'finished') return;
    for (const player of [...party.players.values()]) {
      if (!player.bot || player.quit) continue;
      if (!botDriver) {
        console.warn(`[game] no bot service: bot seat ${player.userId} in ${party.roomCode} is left to the turn timer`);
        continue;
      }
      try {
        botDriver.assertCapacity();
        botDriver.attach(party.roomCode, player.userId, player.bot.level);
      } catch (err) {
        // The turn timer still auto-calls for an unplayed seat, so the game can finish.
        console.warn(`[game] could not restart bot ${player.userId} in ${party.roomCode}:`, (err as Error).message);
      }
    }
  },

  /** Cancels every game timer in every party (server shutdown, before the final snapshot). Party state is left as is. */
  stopAllTimers(): void {
    for (const t of [...disconnectTimers.values(), ...turnTimers.values(), ...abandonTimers.values()]) clearTimeout(t);
    for (const { timer } of autoStarts.values()) clearTimeout(timer);
    autoStarts.clear();
    disconnectTimers.clear();
    turnTimers.clear();
    turnDeadlines.clear();
    abandonTimers.clear();
  },

  /**
   * The player is back (heartbeat resumed, or they rejoined the room):
   * connected again, no longer away, grace timer cancelled. Back from away
   * on their own turn, they get a full turn window instead of the short
   * away auto-call. A paused game (nobody was connected) resumes.
   */
  markPresent(party: PartyState, player: PlayerState): void {
    const wasAway = player.away;
    player.connected = true;
    player.away = false;
    player.disconnectedAt = null;
    player.lastSeenAt = Date.now();
    this.clearDisconnectTimer(party.roomCode, player.userId);
    if (party.status !== 'in_progress') return;
    if (wasAway && party.turnOrder[party.currentTurnIndex] === player.userId) this.scheduleTurnTimer(party);
    this.syncPresence(party);
  },

  /**
   * Re-evaluates a game in progress after anyone's presence changes. With no
   * (non-quit) player connected the game pauses: no turn timer, so away
   * players' turns aren't auto-called and the game can't finish with nobody
   * watching, and the abandon timer starts. Otherwise the abandon timer is
   * cancelled and a paused turn timer resumes. Also moves the host role off
   * an away host.
   */
  syncPresence(party: PartyState): void {
    if (party.status !== 'in_progress') {
      this.clearAbandonTimer(party.roomCode);
      return;
    }
    this.migrateHostFromAway(party);
    if (!anyLivePlayerConnected(party)) {
      this.clearTurnTimer(party.roomCode);
      this.scheduleAbandonTimer(party);
      return;
    }
    this.clearAbandonTimer(party.roomCode);
    if (!turnTimers.has(party.roomCode)) this.scheduleTurnTimer(party);
  },

  /** Starts the abandon countdown if it isn't already running. Firing closes the party: no winner, no history. */
  scheduleAbandonTimer(party: PartyState): void {
    if (abandonTimers.has(party.roomCode)) return;
    const roomCode = party.roomCode;
    const timer = setTimeout(guardTimer('abandon', () => {
      abandonTimers.delete(roomCode);
      const currentParty = partyStore.get(roomCode);
      if (!currentParty || currentParty !== party || currentParty.status !== 'in_progress') return;
      if (anyLivePlayerConnected(currentParty)) return;
      this.closeParty(currentParty);
    }), timing.abandonedGameMs);
    abandonTimers.set(roomCode, timer);
  },

  clearAbandonTimer(roomCode: string): void {
    const t = abandonTimers.get(roomCode);
    if (t) {
      clearTimeout(t);
      abandonTimers.delete(roomCode);
    }
  },

  /**
   * Called on every client heartbeat ping. Without a room code (the client
   * pings from any screen, not just the game room) it applies to every party the user
   * is still in (not quit). Refreshes the player's last-seen
   * timestamp and, if a stale heartbeat had already marked them disconnected
   * or away, reverses that the moment pings resume — same as a fresh socket
   * reconnect. Returns the party if state actually changed (so the caller
   * knows to broadcast), or null if there was nothing to update.
   */
  heartbeat(roomCode: unknown, userId: string): PartyState | null {
    // A finished party's results screen still pings, so its players must stay
    // fresh too: `restartGame` drops anyone whose heartbeat has gone stale.
    const parties =
      typeof roomCode === 'string' && roomCode
        ? [partyStore.get(roomCode)].filter((p): p is PartyState => !!p)
        : partyStore.all().filter((p) => {
            const player = p.players.get(userId);
            return !!player && !player.quit;
          });
    let changed: PartyState | null = null;
    for (const party of parties) {
      const player = party.players.get(userId);
      if (!player) continue;
      player.lastSeenAt = Date.now();
      if (!player.connected) {
        this.markPresent(party, player);
        changed = changed ?? party;
      }
    }
    return changed;
  },

  /**
   * Registered once by the socket layer so internal timers (this one, the
   * disconnect grace timer) can push a fresh broadcast without every call
   * site threading a callback through.
   */
  onStateChange(listener: (party: PartyState) => void): void {
    stateChangeListener = listener;
  },

  /**
   * Tells everyone about a change to this room: the socket layer's listener
   * (which sends each player their state) and then every observer (the
   * bots). The socket layer calls this after every action it handles, and
   * the bot seats after theirs, so bots see human calls and humans see bot
   * calls the same way. Timers use it too.
   */
  publishStateChange(party: PartyState): void {
    emitStateChange(party);
  },

  /**
   * Adds a listener on top of the socket layer's single slots, for the bots.
   * Returns a function that removes it.
   */
  subscribe(observer: EngineObserver): () => void {
    observers.add(observer);
    return () => {
      observers.delete(observer);
    };
  },

  /** Observers currently subscribed (for leak checks). */
  observerCount(): number {
    return observers.size;
  },

  /** Registers what plays bot seats. Returns a function that removes it again (if it is still the one registered). */
  setBotDriver(driver: BotDriver): () => void {
    botDriver = driver;
    return () => {
      if (botDriver === driver) botDriver = null;
    };
  },

  /** Registered once by the socket layer; called whenever a player is removed from a party (restart/end drop, setup timeout, kick). */
  onPlayerRemoved(listener: (roomCode: string, userId: string, reason: RemovalReason) => void): void {
    playerRemovedListener = listener;
  },

  /** Registered once by the socket layer; delivers `party:notice` lines (name changes, bots sent away). */
  onNotice(listener: NoticeListener): void {
    noticeListener = listener;
  },

  /**
   * Hook for lifetime records: called once each time a best-of series is
   * won, with the final table (see `SeriesResult`). Not called for a series
   * cut short (room closed, host switched it off between series). A listener
   * that throws never stops the game. Returns an unsubscribe function.
   */
  onSeriesEnded(listener: (result: SeriesResult) => void): () => void {
    seriesEndedListeners.add(listener);
    return () => {
      seriesEndedListeners.delete(listener);
    };
  },

  /** Registered once by the socket layer; called with the room code whenever a party is closed. */
  onPartyClosed(listener: PartyClosedListener): void {
    partyClosedListener = listener;
  },

  /**
   * Starts (or restarts) the window for whoever is currently up to take
   * their turn: the room's turn limit normally (`timing.turnTimeoutMs` at
   * the default 30 s, scaled for other limits), `timing.awayTurnDelayMs`
   * when that player is away, whatever the limit. That is the deadline
   * players see (`turnEndsAt`); for a present player the timer itself runs
   * `timing.turnGraceMs` longer, so a tap made as the ring hits zero still
   * lands. If it fires and it's still that same player's
   * turn, a random remaining number is auto-called on their behalf
   * (`auto: true` in the call log) and the game keeps moving; nobody is
   * kicked for it. While no player is connected the game is paused and no
   * timer runs (see `syncPresence`).
   */
  scheduleTurnTimer(party: PartyState): void {
    this.clearTurnTimer(party.roomCode);
    if (party.status !== 'in_progress' || party.turnOrder.length === 0) return;
    if (!anyLivePlayerConnected(party)) return; // paused
    const roomCode = party.roomCode;
    const expectedUserId = party.turnOrder[party.currentTurnIndex];
    const away = party.players.get(expectedUserId)?.away === true;
    const delayMs = away ? timing.awayTurnDelayMs : turnTimeoutFor(party.settings, timing.turnTimeoutMs);
    // A present player's last-moment tap is still in flight at the deadline (see TURN_GRACE_MS).
    const fireAfterMs = away ? delayMs : delayMs + timing.turnGraceMs;
    const timer = setTimeout(guardTimer('turn', () => {
      turnTimers.delete(roomCode);
      turnDeadlines.delete(roomCode);
      const currentParty = partyStore.get(roomCode);
      if (!currentParty || currentParty.status !== 'in_progress') return;
      const currentTurnUserId = currentParty.turnOrder[currentParty.currentTurnIndex];
      if (currentTurnUserId !== expectedUserId) return; // already resolved some other way

      const autoNumber = pickRandomRemaining(currentParty.calledNumbers, boardSpec(boardSizeOf(currentParty.settings)).max);
      if (autoNumber !== null) {
        this.resolveCall(currentParty, autoNumber, expectedUserId, true); // reschedules the next turn's timer itself
      }
      emitStateChange(currentParty);
    }), fireAfterMs);
    turnTimers.set(roomCode, timer);
    turnDeadlines.set(roomCode, Date.now() + delayMs);
  },

  clearTurnTimer(roomCode: string): void {
    turnDeadlines.delete(roomCode);
    const t = turnTimers.get(roomCode);
    if (t) {
      clearTimeout(t);
      turnTimers.delete(roomCode);
    }
  },
};
