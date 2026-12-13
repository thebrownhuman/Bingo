/**
 * The daily challenge: every day everyone plays the same solo game against
 * the same three seeded bots (daily.seed.ts), racing to win in the fewest
 * calls.
 *
 * - One ranked attempt per account per IST day. The attempt is used up the
 *   moment the game starts; quitting or the room closing mid-game records it
 *   as 'left' (no rerolls). Any later game that day is practice.
 * - Guests play too, never ranked.
 * - Results go to the daily store only (daily.store.ts). A daily room is a
 *   bot game, so the engine writes no game history and the leaderboard never
 *   sees it.
 * - Today's board: winners first by fewest calls, then earliest finish;
 *   everyone else after. "Friends" narrows it to the accounts you have shared
 *   a real (non-practice) game with, from your own game history.
 */
import { GameError, gameEngine, setDailyHooks } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import type { BotLevel, PartyState, Role } from '../types';
import { Streak, dailyNumber, isDay, istDay, nextDayStartMs, streakFrom } from './daily.calendar';
import { DAILY_SEATS, dailyPlan } from './daily.seed';
import { dailySecret } from './daily.secret';
import { DailyEntry, DailyOutcome, dailyStore } from './daily.store';

export const DAILY_BOARD_SCOPES = ['all', 'friends'] as const;
export type DailyBoardScope = (typeof DAILY_BOARD_SCOPES)[number];

/** Most rows one board answer carries; the viewer's own row always comes along (`me`). */
export const DAILY_BOARD_MAX_ROWS = 100;

export interface DailyBoardRow {
  /** 1-based place among the day's winners; null for anyone who didn't win. */
  rank: number | null;
  displayName: string;
  outcome: DailyOutcome;
  calls: number | null;
  finishedAt: number | null;
  you: boolean;
}

export interface DailyBoard {
  day: string;
  number: number;
  scope: DailyBoardScope;
  rows: DailyBoardRow[];
  me: DailyBoardRow | null;
  /** Ranked attempts that day (in this scope) and how many of them won. */
  players: number;
  winners: number;
}

export interface DailyStatus {
  day: string;
  number: number;
  /** Epoch ms of the next daily (00:00 IST). */
  nextAt: number;
  serverNow: number;
  /** Today's opponents' levels. */
  lineup: BotLevel[];
  /** Today's ranked attempt; null when there is none yet, or for guests and visitors. */
  you: { outcome: DailyOutcome; calls: number | null; rank: number | null } | null;
  /** Accounts only. */
  streak: Streak | null;
  /** Whether a new game now would count (an account with no attempt today). */
  canRank: boolean;
}

export interface DailyPlayer {
  userId: string;
  displayName: string;
  role: Role;
  guest: boolean;
  deviceKey?: string | null;
}

const OUTCOME_ORDER: Record<DailyOutcome, number> = { won: 0, lost: 1, left: 2, playing: 3 };

/** Winners by fewest calls, then earliest finish; then lost, left, still playing. */
function compareEntries(a: [string, DailyEntry], b: [string, DailyEntry]): number {
  const [ida, ea] = a;
  const [idb, eb] = b;
  return (
    OUTCOME_ORDER[ea.outcome] - OUTCOME_ORDER[eb.outcome] ||
    (ea.outcome === 'won' ? (ea.calls ?? 99) - (eb.calls ?? 99) : 0) ||
    (ea.finishedAt ?? ea.startedAt) - (eb.finishedAt ?? eb.startedAt) ||
    ida.localeCompare(idb)
  );
}

/** The accounts (ids) on the viewer's "Friends" board: the viewer and everyone they shared a real game with. */
export function friendIds(viewerId: string): Set<string> {
  const out = new Set([viewerId]);
  const viewer = userStore.byId(viewerId);
  if (!viewer) return out;
  const names = new Set<string>();
  for (const game of viewer.games) for (const name of game.opponents) names.add(name.toLowerCase());
  for (const user of userStore.all()) if (names.has(user.displayName.toLowerCase())) out.add(user.id);
  return out;
}

/** The day's board in one scope, ranked; `viewerId` marks "you". */
export function dailyBoard(day: string, viewerId: string | null, scope: DailyBoardScope = 'all'): DailyBoard {
  let entries = dailyStore.entries(day);
  if (scope === 'friends' && viewerId) {
    const friends = friendIds(viewerId);
    entries = entries.filter(([id]) => friends.has(id));
  }
  entries.sort(compareEntries);
  let winners = 0;
  const rows = entries.map(([id, e]) => {
    const rank = e.outcome === 'won' ? ++winners : null;
    // The name now, if the account still exists; else the one it played under.
    const displayName = userStore.byId(id)?.displayName ?? e.name;
    return { id, row: { rank, displayName, outcome: e.outcome, calls: e.calls, finishedAt: e.finishedAt, you: id === viewerId } };
  });
  return {
    day,
    number: dailyNumber(day),
    scope,
    rows: rows.slice(0, DAILY_BOARD_MAX_ROWS).map((r) => r.row),
    me: rows.find((r) => r.id === viewerId)?.row ?? null,
    players: rows.length,
    winners,
  };
}

/**
 * Days in a row with a ranked attempt, and the best run. For the profile
 * work (badges): call this, it reads only the daily store.
 */
export function dailyStreak(userId: string, now: number = Date.now()): Streak {
  return streakFrom(dailyStore.daysOf(userId), istDay(now));
}

/** The lobby card: today's daily and where this viewer stands. `viewer` is null signed out. */
export function dailyStatus(viewer: { userId: string; guest: boolean } | null, now: number = Date.now()): DailyStatus {
  const day = istDay(now);
  const account = viewer && !viewer.guest ? viewer.userId : null;
  const entry = account ? dailyStore.get(day, account) : undefined;
  const rank = entry?.outcome === 'won' ? dailyBoard(day, account).me?.rank ?? null : null;
  return {
    day,
    number: dailyNumber(day),
    nextAt: nextDayStartMs(now),
    serverNow: now,
    lineup: dailyPlan(day, dailySecret()).bots.map((b) => b.level),
    you: entry ? { outcome: entry.outcome, calls: entry.calls, rank } : null,
    streak: account ? dailyStreak(account, now) : null,
    canRank: !!account && !entry,
  };
}

/**
 * A new daily room for this person, in setup: the three bots already seated
 * (arranging their boards and readying), turn order fixed. The person
 * arranges their board and readies; it starts like any game (auto-start or
 * Start). Ranked when it's an account's first daily today; that is checked
 * again when the game starts.
 */
export function startDaily(player: DailyPlayer, now: number = Date.now()): PartyState {
  gameEngine.assertNotInOtherParty(player.userId);
  gameEngine.leaveFinishedParties(player.userId);
  const day = istDay(now);
  const plan = dailyPlan(day, dailySecret());
  const party = partyStore.create(player.userId, DAILY_SEATS);
  try {
    gameEngine.joinParty(party.roomCode, player.userId, player.displayName, player.role, {
      guest: player.guest,
      deviceKey: player.guest ? (player.deviceKey ?? null) : null,
    });
    party.daily = {
      day,
      number: dailyNumber(day),
      ranked: !player.guest && !dailyStore.get(day, player.userId),
      seed: plan.seed,
      playerId: player.userId,
      bots: [],
      order: [],
    };
    // Everyone is ranked on the same boards and calls, so nobody gets hints, ranked or practice.
    party.hintsLocked = true;
    party.settings = { ...party.settings, hints: 'off' };
    const ids = new Map<number, string>([[0, player.userId]]);
    for (const bot of plan.bots) ids.set(bot.seat, gameEngine.seatDailyBot(party, bot.seat, bot.level, `Bot ${bot.seat}`));
    party.daily.order = plan.order.map((seat) => ids.get(seat)!);
  } catch (err) {
    if (partyStore.get(party.roomCode) === party) gameEngine.closeParty(party);
    throw err;
  }
  return party;
}

/** Engine hooks: the attempt is written at the start and settled at the end. */
const hooks = {
  started(party: PartyState): void {
    const daily = party.daily;
    if (!daily || !daily.ranked) return;
    const player = party.players.get(daily.playerId);
    // Still the same day, still an account, and still no attempt (another tab may have used it).
    const stillRanked = !!player && !player.guest && !player.bot && daily.day === istDay(Date.now()) && !dailyStore.get(daily.day, daily.playerId);
    if (!stillRanked) {
      daily.ranked = false;
      return;
    }
    void dailyStore.put(daily.day, daily.playerId, {
      name: player.displayName,
      outcome: 'playing',
      calls: null,
      startedAt: Date.now(),
      finishedAt: null,
    });
  },
  ended(party: PartyState, how: 'finished' | 'left'): void {
    const daily = party.daily;
    if (!daily || !daily.ranked) return;
    const entry = dailyStore.get(daily.day, daily.playerId);
    // Settled once: a quit is followed by the room closing, which says 'left' again.
    if (!entry || entry.outcome !== 'playing') return;
    const finished = how === 'finished';
    void dailyStore.put(daily.day, daily.playerId, {
      ...entry,
      outcome: finished ? (party.winnerUserIds.includes(daily.playerId) ? 'won' : 'lost') : 'left',
      calls: finished ? party.calledNumbers.length : null,
      finishedAt: finished ? (party.finishedAt ?? Date.now()) : Date.now(),
    });
  },
};

/** Hooks the daily into the engine (once per server; the server calls it at boot). */
export function installDailyHooks(): () => void {
  setDailyHooks(hooks);
  return () => setDailyHooks(null);
}

export function isDailyBoardScope(value: unknown): value is DailyBoardScope {
  return typeof value === 'string' && (DAILY_BOARD_SCOPES as readonly string[]).includes(value);
}

export { GameError, isDay };
