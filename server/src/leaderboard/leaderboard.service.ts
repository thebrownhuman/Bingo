import type { PublicAvatar } from '../types';
import { userStore, HistorySummary } from '../db/userStore';

export const LEADERBOARD_PERIODS = ['all', 'month', 'week'] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
/** "This week" and "this month" are the last 7 and 30 days, so the board is never empty just after a calendar boundary. */
const WINDOW_MS: Record<LeaderboardPeriod, number | null> = { all: null, month: 30 * DAY_MS, week: 7 * DAY_MS };

/** Most rows one answer carries; the viewer's own row always comes along (`me`). */
export const LEADERBOARD_MAX_ROWS = 100;
/** A week/month board slides with the clock even when no game ends, so a cached one is re-ranked after this long. */
export const LEADERBOARD_WINDOW_TTL_MS = 60_000;
/** Longest the ranking runs before giving the event loop a turn. */
const SLICE_MS = 4;

/** One ranked player. Nothing here identifies an account beyond the name the lobby already shows. */
export interface LeaderboardRow {
  rank: number;
  displayName: string;
  games: number;
  wins: number;
  /** wins / games, between 0 and 1. */
  winRate: number;
  /** Wins in a row, counting back from the newest game of the period. */
  streak: number;
  /** This row is the person asking. */
  you: boolean;
  /** For opening the player's profile. */
  userId: string;
  /** The player's avatar, or null for the default look. */
  avatar: PublicAvatar | null;
}

export interface LeaderboardResponse {
  period: LeaderboardPeriod;
  /** Epoch ms the ranking was worked out. */
  generatedAt: number;
  rows: LeaderboardRow[];
  /** The viewer's own row (also in `rows` when it fits), or null when they have no game in the period. */
  me: LeaderboardRow | null;
}

/**
 * A ranked row plus the account it belongs to; the id never leaves the server.
 * No win rate: it is ranked on exactly (see `rank`) and rounded only in the row sent.
 */
type Ranked = Omit<LeaderboardRow, 'you' | 'winRate'>;

interface CacheEntry {
  version: number;
  at: number;
  ranked: Ranked[];
}

const cached = new Map<LeaderboardPeriod, CacheEntry>();
const inFlight = new Map<LeaderboardPeriod, { version: number; promise: Promise<CacheEntry> }>();

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Games, wins and the win streak of one player in one period, or null when they have no game in it. */
function tally(summary: HistorySummary, since: number | null): Pick<Ranked, 'games' | 'wins' | 'streak'> | null {
  let games: number;
  let wins: number;
  let streak = 0;
  let streakOpen = true;
  // Week and month count from `recent`, which holds every game of the window; `results` stops at the history cap.
  const inPeriod = since === null ? summary.results : summary.recent.filter((r) => r.at >= since);
  for (const r of inPeriod) {
    if (streakOpen && r.won) streak += 1;
    else streakOpen = false;
  }
  if (since === null) {
    // Totals, not the kept history: that is capped (see userStore).
    games = summary.gamesPlayed;
    wins = summary.gamesWon;
  } else {
    games = inPeriod.length;
    wins = inPeriod.filter((r) => r.won).length;
  }
  return games > 0 ? { games, wins, streak } : null;
}

/**
 * Compares win rates exactly, by cross-multiplying (no division, no rounding):
 * below 0 when `a` has the higher rate. Rates closer than the rounding in the
 * row sent still order right. Every ranked player has at least one game.
 */
function byWinRate(a: Pick<Ranked, 'wins' | 'games'>, b: Pick<Ranked, 'wins' | 'games'>): number {
  return b.wins * a.games - a.wins * b.games;
}

/** Wins, then win rate, then games played; a full tie shares a rank (1, 1, 3) and is listed by name. */
function rank(entries: Omit<Ranked, 'rank'>[]): Ranked[] {
  entries.sort(
    (a, b) =>
      b.wins - a.wins ||
      byWinRate(a, b) ||
      b.games - a.games ||
      a.displayName.localeCompare(b.displayName) ||
      a.userId.localeCompare(b.userId)
  );
  const out: Ranked[] = [];
  entries.forEach((entry, i) => {
    const prev = out[i - 1];
    const tied = prev && prev.wins === entry.wins && byWinRate(prev, entry) === 0 && prev.games === entry.games;
    out.push({ ...entry, rank: tied ? prev.rank : i + 1 });
  });
  return out;
}

async function compute(period: LeaderboardPeriod, version: number): Promise<CacheEntry> {
  const now = Date.now();
  const windowMs = WINDOW_MS[period];
  const since = windowMs === null ? null : now - windowMs;
  const entries: Omit<Ranked, 'rank'>[] = [];
  let sliceStart = Date.now();
  for (const summary of userStore.summaries()) {
    const t = tally(summary, since);
    if (t) {
      entries.push({ userId: summary.userId, displayName: summary.displayName, avatar: summary.avatar, ...t });
    }
    if (Date.now() - sliceStart >= SLICE_MS) {
      await yieldToEventLoop();
      sliceStart = Date.now();
    }
  }
  // Sorting is the one step that can't be sliced; it is O(n log n) on small rows.
  return { version, at: now, ranked: rank(entries) };
}

function fresh(entry: CacheEntry, period: LeaderboardPeriod): boolean {
  if (entry.version !== userStore.version()) return false;
  return WINDOW_MS[period] === null || Date.now() - entry.at < LEADERBOARD_WINDOW_TTL_MS;
}

async function ranking(period: LeaderboardPeriod): Promise<CacheEntry> {
  const hit = cached.get(period);
  if (hit && fresh(hit, period)) return hit;
  const version = userStore.version();
  // One ranking at a time per period; a request that arrives after a game ended doesn't join one that started before it.
  const running = inFlight.get(period);
  if (running && running.version === version) return running.promise;
  const promise = compute(period, version).then(
    (entry) => {
      // A slower ranking started before a newer one must not replace it.
      const current = cached.get(period);
      if (!current || current.version <= entry.version) cached.set(period, entry);
      if (inFlight.get(period)?.promise === promise) inFlight.delete(period);
      return entry;
    },
    (err) => {
      if (inFlight.get(period)?.promise === promise) inFlight.delete(period);
      throw err;
    }
  );
  inFlight.set(period, { version, promise });
  return promise;
}

function publicRow(r: Ranked, viewerId: string): LeaderboardRow {
  return {
    rank: r.rank,
    displayName: r.displayName,
    games: r.games,
    wins: r.wins,
    // Rounded for display only; the ranking used the exact rate.
    winRate: Math.round((r.wins / r.games) * 10_000) / 10_000,
    streak: r.streak,
    you: r.userId === viewerId,
    userId: r.userId,
    avatar: r.avatar,
  };
}

export const leaderboardService = {
  /** The ranking of every account with a game in `period`, from the cache when nothing has changed since it was made. */
  async get(period: LeaderboardPeriod, viewerId: string): Promise<LeaderboardResponse> {
    const entry = await ranking(period);
    const rows = entry.ranked.slice(0, LEADERBOARD_MAX_ROWS).map((r) => publicRow(r, viewerId));
    const mine = entry.ranked.find((r) => r.userId === viewerId);
    return {
      period,
      generatedAt: entry.at,
      rows,
      me: mine ? publicRow(mine, viewerId) : null,
    };
  },
  /** Forgets every cached ranking (tests). */
  reset(): void {
    cached.clear();
    inFlight.clear();
  },
};
