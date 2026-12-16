import { BoardSpec, boardSpec, isBoardSize } from '../game/board.util';
import { isWinPattern, progressOn, winRule } from '../game/win.pattern';
import { BotInfo, CallRecord, DailyRoom, LayoutHistory, LayoutSwap, PartyState, PartyStatus, PlayerState, Role, RoomSettings, SeriesScore, SeriesState, TeamId } from '../types';
import { MAX_SERIES_SCORES, seriesTarget } from './series';
import { defaultRoomSettings, isBotSpeed, isHintsSetting, isTurnSeconds } from './room.settings';
import { isRoomCode } from './party.store';
import { boardAtLastCall, isTeamId } from './teams';
import { MAX_KICKED_GUESTS, isGuestId } from '../guest/guest.rules';
import { isBotId, isBotLevel } from '../bot/bot.identity';
import { isDay } from '../daily/daily.calendar';

/**
 * On-disk shape of one live room (`<rooms dir>/<CODE>.json`), so a party
 * survives a server restart. Only game state goes in: never auth tokens,
 * socket ids or presence (connected / last seen). Every restored player
 * starts disconnected and has to come back on their own account.
 */
export const ROOM_SNAPSHOT_VERSION = 1;

export interface PlayerSnapshot {
  userId: string;
  displayName: string;
  role: Role;
  layout: (number | null)[];
  ready: boolean;
  quit: boolean;
  away: boolean;
  /** Guest seat (see PlayerState.guest). Missing in files written before guests existed, which means false. */
  guest?: boolean;
  /** Practice bot seat and its level (see PlayerState.bot). Missing in files written before bots, which means null. */
  bot?: BotInfo | null;
  /** Guest seats: hashed device id (see PlayerState.deviceKey). Missing means null. */
  deviceKey?: string | null;
  /** Hints taken this game (see PlayerState.hintsUsed). Written only when above 0; missing means 0. */
  hintsUsed?: number;
  /**
   * The public line count, from the last call (see PlayerState.linesCompleted):
   * kept as is, since a God mode swap since that call must not show after a
   * restart. Missing in older files: recomputed from the board.
   */
  linesCompleted?: number;
  /** The seat's team (see PlayerState.team). Written only in a teams room; every seat has one there. */
  team?: TeamId;
  /**
   * A teams game only: the God mode swaps this seat made since the last call,
   * so after a restart its teammates still see the board as it stood at that
   * call (see `boardAtLastCall`). Written as the fewest swaps that give the
   * same board, since a holder may swap any number of times between calls;
   * missing when there are none. Missing in older files: teammates see the
   * board as saved.
   */
  pendingSwaps?: LayoutSwap[];
}

export interface RoomSnapshotBody {
  roomCode: string;
  adminUserId: string;
  status: PartyStatus;
  maxPlayers: number;
  /** Join order, which host hand-off relies on. */
  players: PlayerSnapshot[];
  turnOrder: string[];
  currentTurnIndex: number;
  calledNumbers: number[];
  calls: CallRecord[];
  winnerUserIds: string[];
  createdAt: number;
  finishedAt: number | null;
  /** See PartyState.hostLeft. Missing in older files, which means false. */
  hostLeft?: boolean;
  /** See PartyState.kickedGuests. Missing in older files, which means nobody. */
  kickedGuests?: { guestIds: string[]; deviceKeys: string[] };
  /** See PartyState.lastHumanActivityAt. Missing in older files: restore time. */
  lastHumanActivityAt?: number;
  /** See PartyState.settings. Missing in older files (or a missing field): the defaults. */
  settings?: Partial<RoomSettings>;
  /** See PartyState.autoStartHeld. Written only when true; missing means false. The countdown itself is never saved. */
  autoStartHeld?: boolean;
  /** See PartyState.hintsLocked. Written only when true; missing means false. */
  hintsLocked?: boolean;
  /** See PartyState.series. Written only when series play is on; missing means off. */
  series?: SeriesState;
  /** See PartyState.daily. Only on a daily challenge room. */
  daily?: DailyRoom;
  /** See PartyState.teams. Written only when true; missing means off (and no seat has a team). */
  teams?: boolean;
  /** See PartyState.finisherUserIds. Written once a game finishes; missing means the winners. */
  finisherUserIds?: string[];
}

export interface RoomSnapshotFile {
  version: typeof ROOM_SNAPSHOT_VERSION;
  /** Epoch ms when this file was written; the restore expiry counts from here. */
  savedAt: number;
  room: RoomSnapshotBody;
}

export function snapshotBody(party: PartyState): RoomSnapshotBody {
  return {
    roomCode: party.roomCode,
    adminUserId: party.adminUserId,
    status: party.status,
    maxPlayers: party.maxPlayers,
    players: [...party.players.values()].map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      role: p.role,
      layout: [...p.layout],
      ready: p.ready,
      quit: p.quit,
      away: p.away,
      guest: p.guest,
      bot: p.bot ? { level: p.bot.level } : null,
      deviceKey: p.deviceKey,
      ...(p.hintsUsed ? { hintsUsed: p.hintsUsed } : {}),
      linesCompleted: p.linesCompleted,
      ...(party.teams && p.team ? { team: p.team } : {}),
      ...(party.teams && party.status !== 'setup' ? pendingSwapsOf(p, party.calls.length) : {}),
    })),
    turnOrder: [...party.turnOrder],
    currentTurnIndex: party.currentTurnIndex,
    calledNumbers: [...party.calledNumbers],
    calls: party.calls.map((c) => ({ number: c.number, byUserId: c.byUserId, auto: c.auto, at: c.at })),
    winnerUserIds: [...party.winnerUserIds],
    createdAt: party.createdAt,
    finishedAt: party.finishedAt,
    hostLeft: party.hostLeft,
    kickedGuests: { guestIds: [...party.kickedGuests.guestIds], deviceKeys: [...party.kickedGuests.deviceKeys] },
    lastHumanActivityAt: party.lastHumanActivityAt,
    settings: {
      turnSeconds: party.settings.turnSeconds,
      botSpeed: party.settings.botSpeed,
      hints: party.settings.hints,
      // Only a 6x6 room writes its size: a 5x5 file stays exactly as before.
      ...(party.settings.boardSize === 6 ? { boardSize: 6 as const } : {}),
      // Likewise Speed: left out when off, so old files and ordinary rooms are unchanged.
      ...(party.settings.speed === true ? { speed: true as const } : {}),
      // Only a Blind room writes it: a normal room's file stays exactly as before.
      ...(party.settings.blind === true ? { blind: true as const } : {}),
      // Only a pattern room writes it: a Classic room's file stays exactly as before.
      ...(party.settings.pattern !== undefined ? { pattern: party.settings.pattern } : {}),
    },
    ...(party.autoStartHeld ? { autoStartHeld: true } : {}),
    ...(party.hintsLocked ? { hintsLocked: true } : {}),
    ...(party.series
      ? {
          series: {
            bestOf: party.series.bestOf,
            games: party.series.games,
            scores: party.series.scores.map((s) => ({ ...s })),
            championUserIds: [...party.series.championUserIds],
          },
        }
      : {}),
    ...(party.daily ? { daily: structuredClone(party.daily) } : {}),
    ...(party.teams ? { teams: true } : {}),
    ...(party.finisherUserIds ? { finisherUserIds: [...party.finisherUserIds] } : {}),
  };
}

export type ParseResult = { ok: true; party: PartyState; savedAt: number } | { ok: false; error: string };

class InvalidSnapshot extends Error {}

/** The fewest swaps that turn `player`'s board at the last call into their board now (see PlayerSnapshot.pendingSwaps). */
function pendingSwapsOf(player: PlayerState, callsMade: number): { pendingSwaps?: LayoutSwap[] } {
  const board = boardAtLastCall(player, callsMade);
  const swaps: LayoutSwap[] = [];
  player.layout.forEach((n, i) => {
    if (board[i] === n) return;
    const j = board.indexOf(n, i + 1);
    [board[i], board[j]] = [board[j], board[i]];
    swaps.push({ a: i, b: j, afterCalls: callsMade });
  });
  return swaps.length ? { pendingSwaps: swaps } : {};
}

/** Saved swaps since the last call: cells on the board, two different ones each, all after the last call. */
function savedSwaps(value: unknown, label: string, cells: number, callsMade: number): LayoutSwap[] {
  if (value === undefined) return [];
  // The fewest swaps that reorder a board are always fewer than its cells.
  if (!Array.isArray(value) || value.length >= cells) fail(`${label} is invalid`);
  const isCell = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < cells;
  return value.map((swap: unknown, k) => {
    if (!isObject(swap) || !isCell(swap['a']) || !isCell(swap['b']) || swap['a'] === swap['b'] || swap['afterCalls'] !== callsMade) {
      fail(`${label}[${k}] is invalid`);
    }
    return { a: swap['a'], b: swap['b'], afterCalls: callsMade };
  });
}

/** A restored board history that starts at the last call, with the swaps made since (so `boardAtLastCall` undoes them). */
function historyFromLastCall(layout: readonly (number | null)[], swaps: LayoutSwap[], callsMade: number): LayoutHistory {
  const initial = [...layout];
  for (const { a, b } of [...swaps].reverse()) [initial[a], initial[b]] = [initial[b], initial[a]];
  return callsMade > 0 ? { initial, swaps, fromCalls: callsMade } : { initial, swaps };
}

function fail(message: string): never {
  throw new InvalidSnapshot(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const STATUSES: readonly PartyStatus[] = ['setup', 'in_progress', 'finished'];
const ROLES: readonly Role[] = ['super_admin', 'admin', 'player'];
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 200;
const MAX_PLAYERS_LIMIT = 8;
/** A stored device key: the first 32 hex characters of a sha256 (see `deviceKey` in guest.identity.ts). */
const DEVICE_KEY_PATTERN = /^[0-9a-f]{32}$/;

function isEpochMs(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function isBoardNumber(n: unknown, spec: BoardSpec): n is number {
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= spec.max;
}

function shortString(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) fail(`${label} must be a non-empty string`);
  return value;
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(`${label} must be a boolean`);
  return value;
}

function uniqueIds(value: unknown, known: Set<string>, label: string): string[] {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  const ids = value.map((id) => shortString(id, MAX_ID_LENGTH, label));
  if (new Set(ids).size !== ids.length) fail(`${label} has duplicates`);
  for (const id of ids) if (!known.has(id)) fail(`${label} names someone who is not in the room`);
  return ids;
}

function parseLayout(value: unknown, label: string, spec: BoardSpec): (number | null)[] {
  if (!Array.isArray(value) || value.length !== spec.cells) fail(`${label} must have ${spec.cells} cells`);
  const filled = value.filter((n) => n !== null);
  if (!filled.every((n) => isBoardNumber(n, spec))) fail(`${label} has a cell outside 1-${spec.max}`);
  if (new Set(filled).size !== filled.length) fail(`${label} repeats a number`);
  return value as (number | null)[];
}

/** A saved public line count (at most the board's rows, columns and two diagonals), or null when the file has none. */
/** A saved public count: lines, or pattern cells marked in a pattern room (at most `most`). */
function savedLines(value: unknown, label: string, most: number): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > most) fail(`${label} is invalid`);
  return value as number;
}

function parsePlayer(value: unknown, index: number, now: number, spec: BoardSpec): PlayerState {
  const label = `players[${index}]`;
  if (!isObject(value)) fail(`${label} must be an object`);
  const role = value['role'];
  if (!ROLES.includes(role as Role)) fail(`${label}.role is unknown`);
  const userId = shortString(value['userId'], MAX_ID_LENGTH, `${label}.userId`);
  const guest = value['guest'] === undefined ? false : bool(value['guest'], `${label}.guest`);
  // The flag and the id must agree: a guest id is never an account, and an account id never a guest.
  if (guest !== isGuestId(userId)) fail(`${label}.guest does not match its userId`);
  if (guest && role !== 'player') fail(`${label} is a guest with an account role`);
  let bot: BotInfo | null = null;
  if (value['bot'] !== undefined && value['bot'] !== null) {
    if (!isObject(value['bot']) || !isBotLevel(value['bot']['level'])) fail(`${label}.bot has an unknown level`);
    bot = { level: value['bot']['level'] };
  }
  // Same rule for bots: the field and the id must agree.
  if ((bot !== null) !== isBotId(userId)) fail(`${label}.bot does not match its userId`);
  if (bot && (guest || role !== 'player')) fail(`${label} is a bot with a guest flag or an account role`);
  let deviceKey: string | null = null;
  if (value['deviceKey'] !== undefined && value['deviceKey'] !== null) {
    if (typeof value['deviceKey'] !== 'string' || !DEVICE_KEY_PATTERN.test(value['deviceKey'])) fail(`${label}.deviceKey is invalid`);
    if (!guest) fail(`${label}.deviceKey on a seat that is not a guest`);
    deviceKey = value['deviceKey'];
  }
  let hintsUsed = 0;
  if (value['hintsUsed'] !== undefined) {
    if (!Number.isInteger(value['hintsUsed']) || (value['hintsUsed'] as number) < 0 || (value['hintsUsed'] as number) > spec.max) fail(`${label}.hintsUsed is invalid`);
    if (bot) fail(`${label}.hintsUsed on a bot seat`);
    hintsUsed = value['hintsUsed'] as number;
  }
  return {
    userId,
    displayName: shortString(value['displayName'], MAX_NAME_LENGTH, `${label}.displayName`),
    role: role as Role,
    layout: parseLayout(value['layout'], `${label}.layout`, spec),
    ready: bool(value['ready'], `${label}.ready`),
    quit: bool(value['quit'], `${label}.quit`),
    away: bool(value['away'], `${label}.away`),
    guest,
    bot,
    deviceKey,
    // Presence is never restored: everyone starts offline until they reconnect.
    connected: false,
    disconnectedAt: null,
    lastSeenAt: now,
    linesCompleted: 0,
    ...(hintsUsed > 0 ? { hintsUsed } : {}),
  };
}

/** A best-of series from the file. Rows may name people no longer in the room (they left and keep their score). */
function parseSeries(raw: unknown): SeriesState {
  if (!isObject(raw)) fail('series must be an object');
  if (raw['bestOf'] !== 3 && raw['bestOf'] !== 5) fail('series.bestOf must be 3 or 5');
  const bestOf = raw['bestOf'];
  const games = raw['games'];
  if (!Number.isInteger(games) || (games as number) < 0 || (games as number) > 10_000) fail('series.games is invalid');
  if (!Array.isArray(raw['scores']) || raw['scores'].length > MAX_SERIES_SCORES) fail('series.scores is invalid');
  const scores: SeriesScore[] = raw['scores'].map((row, i) => {
    const label = `series.scores[${i}]`;
    if (!isObject(row)) fail(`${label} must be an object`);
    const points = row['points'];
    if (!Number.isInteger(points) || (points as number) < 0 || (points as number) > (games as number)) fail(`${label}.points is invalid`);
    const userId = shortString(row['userId'], MAX_ID_LENGTH, `${label}.userId`);
    const guest = bool(row['guest'], `${label}.guest`);
    const bot = bool(row['bot'], `${label}.bot`);
    if (guest !== isGuestId(userId) || bot !== isBotId(userId)) fail(`${label} flags do not match its userId`);
    return { userId, displayName: shortString(row['displayName'], MAX_NAME_LENGTH, `${label}.displayName`), points: points as number, guest, bot };
  });
  const ids = new Set(scores.map((s) => s.userId));
  if (ids.size !== scores.length) fail('series.scores has duplicate userIds');
  const championUserIds = uniqueIds(raw['championUserIds'], ids, 'series.championUserIds');
  // The champions are exactly the rows at the target; a series still running has nobody there.
  const atTarget = scores.filter((s) => s.points >= seriesTarget(bestOf)).map((s) => s.userId);
  if (atTarget.length !== championUserIds.length || !atTarget.every((id) => championUserIds.includes(id))) {
    fail('series.championUserIds does not match the scores');
  }
  return { bestOf, games: games as number, scores, championUserIds };
}

function parseBody(room: unknown, now: number): PartyState {
  if (!isObject(room)) fail('room must be an object');
  const roomCode = room['roomCode'];
  if (!isRoomCode(roomCode)) fail('roomCode is not a room code');
  const status = room['status'] as PartyStatus;
  if (!STATUSES.includes(status)) fail('status is unknown');
  const maxPlayers = room['maxPlayers'];
  if (!Number.isInteger(maxPlayers) || (maxPlayers as number) < 2 || (maxPlayers as number) > MAX_PLAYERS_LIMIT) {
    fail('maxPlayers is out of range');
  }
  if (!Array.isArray(room['players']) || room['players'].length === 0 || room['players'].length > (maxPlayers as number)) {
    fail('players must list 1..maxPlayers players');
  }
  const settings = defaultRoomSettings();
  if (room['settings'] !== undefined) {
    const raw = room['settings'];
    if (!isObject(raw)) fail('settings must be an object');
    if (raw['turnSeconds'] !== undefined) {
      if (!isTurnSeconds(raw['turnSeconds'])) fail('settings.turnSeconds is unknown');
      settings.turnSeconds = raw['turnSeconds'];
    }
    if (raw['botSpeed'] !== undefined) {
      if (!isBotSpeed(raw['botSpeed'])) fail('settings.botSpeed is unknown');
      settings.botSpeed = raw['botSpeed'];
    }
    if (raw['hints'] !== undefined) {
      if (!isHintsSetting(raw['hints'])) fail('settings.hints is unknown');
      settings.hints = raw['hints'];
    }
    // Files from before 6x6 have no size: 5x5. A 5x5 room leaves it out.
    if (raw['boardSize'] !== undefined) {
      if (!isBoardSize(raw['boardSize'])) fail('settings.boardSize is unknown');
      if (raw['boardSize'] === 6) settings.boardSize = 6;
    }
    // Files from before Speed have none: off.
    if (raw['speed'] !== undefined) {
      if (typeof raw['speed'] !== 'boolean') fail('settings.speed is unknown');
      if (raw['speed']) settings.speed = true;
    }
    // Files from before Blind mode have no flag: off. An off room leaves it out.
    if (raw['blind'] !== undefined) {
      if (typeof raw['blind'] !== 'boolean') fail('settings.blind is unknown');
      if (raw['blind'] === true) settings.blind = true;
    }
    // Files from before patterns have none: Classic. A Classic room leaves it out.
    if (raw['pattern'] !== undefined) {
      if (!isWinPattern(raw['pattern'])) fail('settings.pattern is unknown');
      if (raw['pattern'] !== 'classic') settings.pattern = raw['pattern'];
    }
  }
  // Every board, call and line count is checked against the room's size.
  const spec = boardSpec(settings.boardSize === 6 ? 6 : 5);
  const players = room['players'].map((p, i) => parsePlayer(p, i, now, spec));
  const byId = new Map(players.map((p) => [p.userId, p]));
  if (byId.size !== players.length) fail('players has duplicate userIds');
  const known = new Set(byId.keys());

  const daily = room['daily'] === undefined ? undefined : parseDaily(room['daily'], byId);
  if (daily && spec.size !== 5) fail('a daily room is 5x5');
  if (daily && settings.speed) fail('a daily room has no Speed');
  if (daily && settings.pattern) fail('a daily room plays Classic');
  const rule = winRule(spec.size, settings.pattern ?? 'classic');
  const hostLeft = room['hostLeft'] === undefined ? false : bool(room['hostLeft'], 'hostLeft');
  let adminUserId: string;
  if (hostLeft) {
    // Host-less: only a game in progress or its results screen, with no host named.
    if (room['adminUserId'] !== '') fail('a host-less room names a host');
    if (status === 'setup') fail('a room in setup is host-less');
    adminUserId = '';
  } else {
    adminUserId = shortString(room['adminUserId'], MAX_ID_LENGTH, 'adminUserId');
    if (!known.has(adminUserId)) fail('adminUserId is not in the room');
    // A guest hosts only their own daily (nobody else is in it).
    if (byId.get(adminUserId)!.guest && daily?.playerId !== adminUserId) fail('the host is a guest');
    if (byId.get(adminUserId)!.bot) fail('the host is a bot');
  }

  const kickedGuests = { guestIds: new Set<string>(), deviceKeys: new Set<string>() };
  if (room['kickedGuests'] !== undefined) {
    const k = room['kickedGuests'];
    if (!isObject(k) || !Array.isArray(k['guestIds']) || !Array.isArray(k['deviceKeys'])) fail('kickedGuests is invalid');
    if (k['guestIds'].length > MAX_KICKED_GUESTS || k['deviceKeys'].length > MAX_KICKED_GUESTS) fail('kickedGuests is too long');
    for (const id of k['guestIds']) {
      if (typeof id !== 'string' || id.length > MAX_ID_LENGTH || !isGuestId(id)) fail('kickedGuests.guestIds has a non-guest id');
      kickedGuests.guestIds.add(id);
    }
    for (const key of k['deviceKeys']) {
      if (typeof key !== 'string' || !DEVICE_KEY_PATTERN.test(key)) fail('kickedGuests.deviceKeys is invalid');
      kickedGuests.deviceKeys.add(key);
    }
  }
  if (room['autoStartHeld'] !== undefined && typeof room['autoStartHeld'] !== 'boolean') fail('autoStartHeld must be a boolean');
  const autoStartHeld = room['autoStartHeld'] === true && status === 'setup';
  if (room['hintsLocked'] !== undefined && typeof room['hintsLocked'] !== 'boolean') fail('hintsLocked must be a boolean');
  const series = room['series'] === undefined ? null : parseSeries(room['series']);
  // Teams: on only when the file says so, and then every seat names its team; off, no seat may.
  if (room['teams'] !== undefined && room['teams'] !== true) fail('teams must be true when present');
  const teams = room['teams'] === true;
  (room['players'] as unknown[]).forEach((raw, i) => {
    const team = (raw as Record<string, unknown>)['team'];
    if (!teams && team !== undefined) fail(`players[${i}].team in a room without teams`);
    if (teams && !isTeamId(team)) fail(`players[${i}].team is missing or unknown`);
    if (teams) players[i].team = team as TeamId;
  });
  const lastHumanActivityAt = room['lastHumanActivityAt'] === undefined ? now : room['lastHumanActivityAt'];
  if (!isEpochMs(lastHumanActivityAt)) fail('lastHumanActivityAt is invalid');

  const turnOrder = uniqueIds(room['turnOrder'], known, 'turnOrder');
  const currentTurnIndex = room['currentTurnIndex'];
  if (!Number.isInteger(currentTurnIndex) || (currentTurnIndex as number) < 0) fail('currentTurnIndex is invalid');

  if (!Array.isArray(room['calledNumbers']) || !room['calledNumbers'].every((n) => isBoardNumber(n, spec))) fail('calledNumbers is invalid');
  const calledNumbers = [...(room['calledNumbers'] as number[])];
  if (new Set(calledNumbers).size !== calledNumbers.length) fail('calledNumbers repeats a number');

  if (!Array.isArray(room['calls']) || room['calls'].length !== calledNumbers.length) fail('calls must match calledNumbers');
  const calls: CallRecord[] = room['calls'].map((c, i) => {
    if (!isObject(c)) fail(`calls[${i}] must be an object`);
    if (c['number'] !== calledNumbers[i]) fail(`calls[${i}].number does not match calledNumbers`);
    if (!isEpochMs(c['at'])) fail(`calls[${i}].at is invalid`);
    return {
      number: c['number'] as number,
      byUserId: shortString(c['byUserId'], MAX_ID_LENGTH, `calls[${i}].byUserId`),
      auto: bool(c['auto'], `calls[${i}].auto`),
      at: c['at'],
    };
  });

  const winnerUserIds = uniqueIds(room['winnerUserIds'], known, 'winnerUserIds');
  const finisherUserIds = room['finisherUserIds'] === undefined ? undefined : uniqueIds(room['finisherUserIds'], known, 'finisherUserIds');
  if (finisherUserIds && status !== 'finished') fail('finisherUserIds in a game that has not finished');
  if (finisherUserIds?.some((id) => !winnerUserIds.includes(id))) fail('finisherUserIds names someone who did not win');
  if (!isEpochMs(room['createdAt'])) fail('createdAt is invalid');
  const finishedAt = room['finishedAt'];
  if (finishedAt !== null && !isEpochMs(finishedAt)) fail('finishedAt is invalid');

  if (status === 'setup') {
    if (turnOrder.length || calledNumbers.length || winnerUserIds.length) fail('a room in setup has game data');
    if (players.some((p) => p.quit || p.away)) fail('a room in setup has quit or away players');
    if (players.some((p) => p.ready && p.layout.includes(null))) fail('a ready player has an unfinished board');
  } else {
    // A started game: every board is full, and the turn points at someone still playing.
    if (players.some((p) => p.layout.includes(null))) fail('a started game has an unfinished board');
    for (const id of turnOrder) if (byId.get(id)!.quit) fail('turnOrder names a player who quit');
  }
  if (status === 'in_progress') {
    if (turnOrder.length === 0 || (currentTurnIndex as number) >= turnOrder.length) fail('turn is out of range');
    if (winnerUserIds.length) fail('a game in progress has winners');
    if (finishedAt !== null) fail('a game in progress has finishedAt');
  }
  if (status === 'finished') {
    if (finishedAt === null) fail('a finished game has no finishedAt');
    if (winnerUserIds.length === 0) fail('a finished game has no winner');
  }

  // The public count as of the last call: as saved (a swap since must not
  // show), or from the board in a file from before it was saved.
  players.forEach((p, i) => {
    const saved = savedLines((room['players'] as Record<string, unknown>[])[i]['linesCompleted'], `players[${i}].linesCompleted`, rule.lines.length);
    p.linesCompleted = status === 'setup' ? 0 : (saved ?? progressOn(p.layout, calledNumbers, rule.pattern));
  });
  // A teams game: swaps since the last call stay hidden from teammates (see PlayerSnapshot.pendingSwaps).
  players.forEach((p, i) => {
    const raw = (room['players'] as Record<string, unknown>[])[i]['pendingSwaps'];
    const swaps = savedSwaps(raw, `players[${i}].pendingSwaps`, p.layout.length, calledNumbers.length);
    if (status !== 'setup' && swaps.length) p.layoutHistory = historyFromLastCall(p.layout, swaps, calledNumbers.length);
  });
  if (status !== 'in_progress') for (const p of players) p.away = false;
  // Hints belong to a game: a room in setup has none used.
  if (status === 'setup') for (const p of players) delete p.hintsUsed;

  return {
    roomCode: roomCode as string,
    adminUserId,
    hostLeft,
    kickedGuests,
    lastHumanActivityAt: lastHumanActivityAt as number,
    status,
    maxPlayers: maxPlayers as number,
    settings,
    players: byId,
    turnOrder,
    currentTurnIndex: currentTurnIndex as number,
    calledNumbers,
    calls,
    winnerUserIds,
    createdAt: room['createdAt'] as number,
    finishedAt: finishedAt as number | null,
    ...(autoStartHeld ? { autoStartHeld: true } : {}),
    ...(series ? { series } : {}),
    ...(room['hintsLocked'] === true ? { hintsLocked: true } : {}),
    ...(daily ? { daily } : {}),
    ...(teams ? { teams: true } : {}),
    ...(finisherUserIds ? { finisherUserIds } : {}),
  };
}

/** A daily room's plan: every seat it names is in the room, the bots as bots of the stated level. */
function parseDaily(value: unknown, byId: Map<string, PlayerState>): DailyRoom {
  if (!isObject(value)) fail('daily must be an object');
  if (!isDay(value['day'])) fail('daily.day is not a day');
  if (!Number.isInteger(value['number'])) fail('daily.number must be an integer');
  const ranked = bool(value['ranked'], 'daily.ranked');
  if (!Number.isInteger(value['seed']) || (value['seed'] as number) < 0 || (value['seed'] as number) > 0xffffffff) fail('daily.seed is invalid');
  const playerId = shortString(value['playerId'], MAX_ID_LENGTH, 'daily.playerId');
  const player = byId.get(playerId);
  if (!player || player.bot) fail('daily.playerId is not a person in the room');
  if (!Array.isArray(value['bots'])) fail('daily.bots must be an array');
  const bots = value['bots'].map((b) => {
    if (!isObject(b)) fail('daily.bots has an invalid seat');
    const userId = shortString(b['userId'], MAX_ID_LENGTH, 'daily.bots.userId');
    if (!Number.isInteger(b['seat']) || (b['seat'] as number) < 1) fail('daily.bots.seat is invalid');
    if (!isBotLevel(b['level']) || byId.get(userId)?.bot?.level !== b['level']) fail('daily.bots names a seat that is not that bot');
    return { userId, seat: b['seat'] as number, level: b['level'] };
  });
  const order = uniqueIds(value['order'], new Set(byId.keys()), 'daily.order');
  return { day: value['day'], number: value['number'] as number, ranked, seed: value['seed'] as number, playerId, bots, order };
}

/**
 * Validates a snapshot read from disk and rebuilds the party from it. Nothing
 * in the file is trusted: shape, ranges and cross-references are all checked,
 * derived fields are recomputed, and presence starts offline. `expectedCode`
 * is the file name's room code, which must match the one inside.
 */
export function parseRoomSnapshot(raw: unknown, expectedCode?: string, now: number = Date.now()): ParseResult {
  try {
    if (!isObject(raw)) fail('not an object');
    if (raw['version'] !== ROOM_SNAPSHOT_VERSION) fail(`unsupported version ${JSON.stringify(raw['version'])}`);
    if (!isEpochMs(raw['savedAt'])) fail('savedAt is invalid');
    const party = parseBody(raw['room'], now);
    if (expectedCode !== undefined && party.roomCode !== expectedCode) fail('room code does not match the file name');
    return { ok: true, party, savedAt: raw['savedAt'] };
  } catch (err) {
    if (err instanceof InvalidSnapshot) return { ok: false, error: err.message };
    throw err;
  }
}
