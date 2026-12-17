import type { PublicAvatar } from '../types';
import { HistorySummary, GAME_HISTORY_LIMIT, userStore } from '../db/userStore';
import { keysBetween, parseKey, seasonEnd, seasonKeyOf, seasonLabel, seasonStart } from './season.time';
import { seasonStore } from './season.store';
import { ArchivedSeason, Podium, SeasonRow } from './season.types';
import { seasonBadgeId } from './season.badges';

/**
 * Monthly seasons: the leaderboard of one IST calendar month.
 *
 * What counts: games a player finished (or quit) in the month that were
 * recorded to their history and had at least two people at the table. Games
 * with a bot seated are practice games and are never recorded, offline games
 * never reach the server, and guests have no account, so none of them can
 * count. This is the same record the all-time board reads (`recordGame`).
 *
 * Ranking: wins, then win rate, then games. Only players with at least
 * SEASON_MIN_GAMES games are ranked, so one lucky game can't take a season;
 * the rest are listed after them with rank 0 ("not ranked yet").
 */
export const SEASON_MIN_GAMES = 3;
/** Most rows a season answer or an archive keeps. */
export const SEASON_MAX_ROWS = 100;
/** Seats a game needs to count: two people at least (every recorded game is bot-free). */
export const SEASON_MIN_SEATS = 2;
/** A season is frozen this long after its last instant, so a game that was still being recorded at midnight lands in it. */
export const FREEZE_GRACE_MS = 60_000;
/** Longest wait of one timer; a longer wait re-arms itself (setTimeout tops out near 24.8 days). */
const MAX_TIMER_MS = 6 * 60 * 60 * 1000;

export class SeasonError extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string
  ) {
    super(message);
  }
}

/** One row of a season answer. Same shape as a leaderboard row, so the client shares its row template. */
export interface SeasonBoardRow {
  /** 1 and up when ranked; 0 when the player has too few games to be ranked yet. */
  rank: number;
  displayName: string;
  games: number;
  wins: number;
  winRate: number;
  streak: number;
  you: boolean;
  /** Empty when the account is gone. */
  userId: string;
  avatar: PublicAvatar | null;
}

export interface SeasonResponse {
  key: string;
  /** The month's name in English ("Nov 2026"); the client names it in the player's language. */
  label: string;
  /** The season still running: its numbers move. A past season is final. */
  current: boolean;
  minGames: number;
  generatedAt: number;
  rows: SeasonBoardRow[];
  me: SeasonBoardRow | null;
}

export interface SeasonListResponse {
  /** Key of the running season. */
  current: string;
  minGames: number;
  /** Past seasons that had at least one game, newest first. */
  seasons: { key: string; label: string }[];
}

interface Tally {
  userId: string;
  displayName: string;
  games: number;
  wins: number;
  streak: number;
}

/** Newest-first results of one player inside [start, end) that count. */
function seasonResults(summary: HistorySummary, start: number, end: number): { won: boolean }[] {
  const inMonth = (at: number): boolean => at >= start && at < end;
  const counted = summary.results.filter((r) => inMonth(r.at) && r.seats >= SEASON_MIN_SEATS);
  // The kept history stops at its cap; `recent` (a month's worth, no seat counts) fills in older games of the month.
  if (summary.results.length >= GAME_HISTORY_LIMIT) {
    const oldestKept = summary.results[summary.results.length - 1].at;
    for (const r of summary.recent) if (inMonth(r.at) && r.at < oldestKept) counted.push({ ...r, seats: SEASON_MIN_SEATS });
  }
  return counted;
}

function tally(summary: HistorySummary, start: number, end: number): Tally | null {
  const results = seasonResults(summary, start, end);
  if (results.length === 0) return null;
  let streak = 0;
  for (const r of results) {
    if (!r.won) break;
    streak += 1;
  }
  return { userId: summary.userId, displayName: summary.displayName, games: results.length, wins: results.filter((r) => r.won).length, streak };
}

const ranked = (t: Pick<Tally, 'games'>): boolean => t.games >= SEASON_MIN_GAMES;

/** Exact win-rate comparison by cross-multiplying: below 0 when `a` has the higher rate. */
const byWinRate = (a: Tally, b: Tally): number => b.wins * a.games - a.wins * b.games;

/** Ranks a month's tallies: see the file comment. A full tie shares a rank (1, 1, 3). */
export function rankSeason(tallies: Tally[]): SeasonRow[] {
  const inRank = tallies.filter(ranked).sort((a, b) => b.wins - a.wins || byWinRate(a, b) || b.games - a.games || a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
  const rest = tallies.filter((t) => !ranked(t)).sort((a, b) => b.wins - a.wins || b.games - a.games || a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
  const out: SeasonRow[] = [];
  inRank.forEach((t, i) => {
    const prev = inRank[i - 1];
    const tied = prev && prev.wins === t.wins && byWinRate(prev, t) === 0 && prev.games === t.games;
    out.push({ ...t, rank: tied ? out[i - 1].rank : i + 1 });
  });
  for (const t of rest) out.push({ ...t, rank: 0 });
  return out;
}

/** Top three places of a ranked month; a player needs a win. Ties share a place. */
export function podiumOf(rows: readonly SeasonRow[]): Podium[] {
  return rows.filter((r) => r.rank >= 1 && r.rank <= 3 && r.wins >= 1).map((r) => ({ userId: r.userId, place: r.rank as 1 | 2 | 3 }));
}

/** Every account's tally for one month, ranked. Synchronous: the data is small and it reads one consistent snapshot. */
function computeSeason(key: string): SeasonRow[] {
  const start = seasonStart(key);
  const end = seasonEnd(key);
  const tallies: Tally[] = [];
  for (const summary of userStore.summaries()) {
    const t = tally(summary, start, end);
    if (t) tallies.push(t);
  }
  return rankSeason(tallies);
}

/** The oldest game anyone has recorded (any kind), or null when none. */
function oldestGame(): number | null {
  let oldest: number | null = null;
  const note = (at: number | undefined): void => {
    if (at !== undefined && Number.isFinite(at) && (oldest === null || at < oldest)) oldest = at;
  };
  for (const s of userStore.summaries()) {
    // Newest first in practice; the minimum doesn't lean on that.
    for (const r of s.results) note(r.at);
    for (const r of s.recent) note(r.at);
  }
  return oldest;
}

const live = new Map<string, { version: number; rows: SeasonRow[]; at: number }>();

function liveSeason(key: string): { rows: SeasonRow[]; at: number } {
  const version = userStore.version();
  const hit = live.get(key);
  if (hit && hit.version === version) return hit;
  for (const [k, v] of live) if (v.version !== version) live.delete(k);
  const entry = { version, rows: computeSeason(key), at: Date.now() };
  live.set(key, entry);
  return entry;
}

function publicRow(r: SeasonRow, viewerId: string): SeasonBoardRow {
  const exists = userStore.byId(r.userId) !== undefined;
  return {
    rank: r.rank,
    displayName: r.displayName,
    games: r.games,
    wins: r.wins,
    winRate: r.games > 0 ? Math.round((r.wins / r.games) * 10_000) / 10_000 : 0,
    streak: r.streak,
    you: r.userId === viewerId,
    userId: exists ? r.userId : '',
    avatar: exists ? userStore.avatarOf(r.userId) : null,
  };
}

let firstVersion = -1;
let timer: NodeJS.Timeout | null = null;
let sweeping: Promise<string[]> = Promise.resolve([]);
let regranted = false;

/** Keeps the first-game date current (it only ever moves back) and returns it. */
function firstGameAt(): number | null {
  const version = userStore.version();
  if (version !== firstVersion) {
    firstVersion = version;
    const oldest = oldestGame();
    if (oldest !== null) seasonStore.noteFirstGame(oldest);
  }
  return seasonStore.firstGameAt();
}

/** Gives the podium its badges. Safe to repeat: an account that holds one is skipped. Returns how many were new. */
function grantBadges(season: Pick<ArchivedSeason, 'key' | 'podium'>): number {
  const at = seasonEnd(season.key);
  let fresh = 0;
  for (const p of season.podium) if (userStore.grantBadge(p.userId, seasonBadgeId(season.key, p.place), at)) fresh += 1;
  return fresh;
}

async function sweepOnce(now: number): Promise<string[]> {
  const current = seasonKeyOf(now);
  const first = firstGameAt();
  const frozen: string[] = [];
  if (first !== null) {
    for (const key of keysBetween(seasonKeyOf(first), current)) {
      if (key >= current || now < seasonEnd(key) + FREEZE_GRACE_MS || seasonStore.has(key)) continue;
      const rows = computeSeason(key);
      const season: ArchivedSeason = { key, frozenAt: now, rows: rows.slice(0, SEASON_MAX_ROWS), podium: podiumOf(rows) };
      // Frozen (and saved) first, badges second: a crash in between is repaired by the re-grant below, which skips badges already held.
      if (await seasonStore.freeze(season)) {
        frozen.push(key);
        grantBadges(season);
      }
    }
  }
  if (!regranted || frozen.length > 0) {
    regranted = true;
    for (const season of seasonStore.all()) grantBadges(season);
  }
  return frozen;
}

function validate(rawKey: unknown, now: number): string {
  const ym = parseKey(rawKey);
  if (!ym) throw new SeasonError(400, 'A season looks like 2026-11 (year and month).');
  const key = rawKey as string;
  const current = seasonKeyOf(now);
  if (key > current) throw new SeasonError(400, 'That season has not started yet.');
  if (key === current) return key;
  const first = firstGameAt();
  if (first === null || key < seasonKeyOf(first)) throw new SeasonError(404, 'No games were played in that season.');
  return key;
}

function arm(): void {
  const now = Date.now();
  const due = seasonEnd(seasonKeyOf(now)) + FREEZE_GRACE_MS - now;
  timer = setTimeout(() => {
    timer = null;
    void seasonService.sweep().finally(arm);
  }, Math.max(1_000, Math.min(due, MAX_TIMER_MS)));
  timer.unref();
}

export const seasonService = {
  /**
   * Freezes every finished season that isn't yet (the back-fill after downtime
   * included) and hands out their badges. One sweep at a time; idempotent.
   * Resolves with the keys frozen by this call.
   */
  sweep(now: number = Date.now()): Promise<string[]> {
    const run = sweeping.then(() => sweepOnce(now));
    sweeping = run.catch((err) => {
      console.error('[seasons] sweep failed:', err);
      return [];
    });
    return run;
  },

  /**
   * Test-only (the e2e server's control port): freezes `key` again from the
   * records as they are now, replacing any archive, and hands out its badges.
   * The e2e players are created by the tests themselves, so their games land
   * in a past month after the boot sweep has already archived it empty.
   */
  async refreezeForTests(key: string, now: number = Date.now()): Promise<void> {
    if (!parseKey(key) || key >= seasonKeyOf(now)) throw new SeasonError(400, 'Only a past season can be frozen.');
    await this.sweep(now);
    const rows = computeSeason(key);
    const season: ArchivedSeason = { key, frozenAt: now, rows: rows.slice(0, SEASON_MAX_ROWS), podium: podiumOf(rows) };
    await seasonStore.freeze(season, true);
    grantBadges(season);
  },

  /** Sweeps now (the server may have been down at midnight) and again after each month rollover. */
  async start(): Promise<void> {
    this.stop();
    await this.sweep().catch((err) => console.error('[seasons] could not freeze past seasons:', err));
    arm();
  },

  stop(): void {
    if (timer) clearTimeout(timer);
    timer = null;
  },

  /** Seasons a player can pick: the running one and past ones that had games. */
  async list(now: number = Date.now()): Promise<SeasonListResponse> {
    await this.sweep(now);
    const current = seasonKeyOf(now);
    const first = firstGameAt();
    const seasons: SeasonListResponse['seasons'] = [];
    if (first !== null) {
      for (const key of keysBetween(seasonKeyOf(first), current).reverse()) {
        if (key >= current) continue;
        const frozen = seasonStore.get(key);
        const hasGames = frozen ? frozen.rows.length > 0 : liveSeason(key).rows.length > 0;
        if (hasGames) seasons.push({ key, label: seasonLabel(key) });
      }
    }
    return { current, minGames: SEASON_MIN_GAMES, seasons };
  },

  /** One season's board for `viewerId`. Throws SeasonError for a key that is malformed, in the future or before the first game. */
  async get(rawKey: unknown, viewerId: string, now: number = Date.now()): Promise<SeasonResponse> {
    await this.sweep(now);
    const key = validate(rawKey, now);
    const current = key === seasonKeyOf(now);
    const frozen = current ? undefined : seasonStore.get(key);
    const source = frozen ? { rows: frozen.rows, at: frozen.frozenAt } : liveSeason(key);
    const mine = source.rows.find((r) => r.userId === viewerId);
    return {
      key,
      label: seasonLabel(key),
      current,
      minGames: SEASON_MIN_GAMES,
      generatedAt: source.at,
      rows: source.rows.slice(0, SEASON_MAX_ROWS).map((r) => publicRow(r, viewerId)),
      me: mine ? publicRow(mine, viewerId) : null,
    };
  },

  /** Tests: forget the ranking cache and sweep state. */
  resetForTests(): void {
    this.stop();
    live.clear();
    firstVersion = -1;
    sweeping = Promise.resolve([]);
    regranted = false;
  },
};

