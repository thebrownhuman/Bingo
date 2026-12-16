import { BotLevel, BotRecord, GameRecord, PlayerTotals, User } from '../types';
import { awardBadges } from './badges';

/** At most this many distinct opponents are kept for the Social badge and profile; far more than any friend group. */
export const MAX_TRACKED_OPPONENTS = 500;

/** The players are in India; the container runs in UTC, so its local clock is no use here. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

function hourIn(at: number, zone: string): number | null {
  try {
    const n = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: zone }).format(new Date(at)));
    return Number.isInteger(n) ? n : null;
  } catch {
    return null; // An unknown zone name.
  }
}

/**
 * Night owl and Early bird read the hour a game ended in this time zone:
 * BINGO_TIME_ZONE (an IANA name) when set and valid, else Asia/Kolkata.
 */
export function hourOf(at: number): number {
  const zone = process.env.BINGO_TIME_ZONE?.trim();
  return (zone ? hourIn(at, zone) : null) ?? hourIn(at, DEFAULT_TIME_ZONE) ?? new Date(at).getUTCHours();
}

export function emptyTotals(): PlayerTotals {
  return {
    coWins: 0,
    currentStreak: 0,
    bestStreak: 0,
    fastestWin: null,
    fastestWin6: null,
    comebacks: 0,
    nightGames: 0,
    earlyGames: 0,
    bigGames: 0,
    seriesWins: 0,
    opponents: [],
    h2h: {},
    seriesH2h: {},
  };
}

function addOpponent(totals: PlayerTotals, key: string): void {
  if (totals.opponents.includes(key) || totals.opponents.length >= MAX_TRACKED_OPPONENTS) return;
  totals.opponents.push(key);
}

/** Applies one finished game (newest) to the totals. */
export function applyRecord(totals: PlayerTotals, record: GameRecord, userId: string): void {
  if (record.won) {
    totals.currentStreak += 1;
    totals.bestStreak = Math.max(totals.bestStreak, totals.currentStreak);
    if (record.coWin) totals.coWins += 1;
    // A pattern game (Four corners can be won in 4 calls) counts for neither
    // the fastest win nor a comeback: both are measured in Classic lines.
    const classic = record.pattern === undefined;
    if (classic && typeof record.calls === 'number' && record.calls > 0) {
      // Each board size keeps its own: a 6x6 win takes at least 24 calls, a 5x5 one 16.
      if (record.boardSize === 6) totals.fastestWin6 = Math.min(totals.fastestWin6 ?? Infinity, record.calls);
      else totals.fastestWin = totals.fastestWin === null ? record.calls : Math.min(totals.fastestWin, record.calls);
    }
    if (classic && (record.trailedBy ?? 0) >= 2) totals.comebacks += 1;
  } else {
    totals.currentStreak = 0;
  }
  const at = Date.parse(record.playedAt);
  if (Number.isFinite(at)) {
    const hour = hourOf(at);
    if (hour < 5) totals.nightGames += 1;
    else if (hour < 8) totals.earlyGames += 1;
  }
  if ((record.seats ?? record.opponents.length + 1) >= 6) totals.bigGames += 1;

  if (record.opponentIds) {
    const winners = record.winnerIds ?? [];
    const iWon = winners.includes(userId) || record.won;
    for (const id of record.opponentIds) {
      if (id === userId) continue;
      addOpponent(totals, id);
      const entry = totals.h2h[id] ?? [0, 0, 0];
      const theyWon = winners.includes(id);
      if (iWon && !theyWon) entry[0] += 1;
      if (theyWon && !iWon) entry[1] += 1;
      entry[2] += 1;
      totals.h2h[id] = entry;
    }
  } else {
    // Written before ids were kept: only names, so Social counts by name.
    for (const name of record.opponents) addOpponent(totals, `name:${name}`);
  }
}

/**
 * A won series, on one account's totals: a series win when it is among the
 * champions, and one series together with each other account at the table.
 * Like games, co-champions count for neither in their head-to-head.
 */
export function applySeries(totals: PlayerTotals, userId: string, opponentIds: readonly string[], championIds: readonly string[]): void {
  const iWon = championIds.includes(userId);
  if (iWon) totals.seriesWins += 1;
  for (const id of new Set(opponentIds)) {
    if (id === userId) continue;
    const entry = totals.seriesH2h[id] ?? [0, 0, 0];
    const theyWon = championIds.includes(id);
    if (iWon && !theyWon) entry[0] += 1;
    if (theyWon && !iWon) entry[1] += 1;
    entry[2] += 1;
    totals.seriesH2h[id] = entry;
  }
}

/** Totals rebuilt from the kept history (oldest first), for files written before totals existed. */
export function totalsFromHistory(games: GameRecord[], userId: string): PlayerTotals {
  const totals = emptyTotals();
  for (let i = games.length - 1; i >= 0; i--) applyRecord(totals, games[i], userId);
  return totals;
}

/** Fewest calls among the kept wins of one board size, or null. */
function fastestKept(games: readonly GameRecord[], six: boolean): number | null {
  let best: number | null = null;
  for (const g of games) {
    if (!g.won || g.pattern !== undefined || typeof g.calls !== 'number' || g.calls <= 0 || (g.boardSize === 6) !== six) continue;
    best = best === null ? g.calls : Math.min(best, g.calls);
  }
  return best;
}

/**
 * The fastest wins per board size from stored totals. Totals saved before
 * the split (no `fastestWin6`) kept one fastest win over both sizes, so a
 * 6x6 win may sit in `fastestWin`: 6x6 is recent, so its wins are in the
 * kept history. When the stored value is matched by a kept 6x6 win and by
 * no kept 5x5 win, the 5x5 one is rebuilt from the kept 5x5 wins.
 */
function fastestBySize(t: Partial<PlayerTotals>, games: readonly GameRecord[]): Pick<PlayerTotals, 'fastestWin' | 'fastestWin6'> {
  const valid = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const stored = valid(t.fastestWin);
  if ('fastestWin6' in t) return { fastestWin: stored, fastestWin6: valid(t.fastestWin6) };
  const six = fastestKept(games, true);
  const fromSix = stored !== null && games.some((g) => g.won && g.boardSize === 6 && g.calls === stored) && !games.some((g) => g.won && g.boardSize !== 6 && g.calls === stored);
  return { fastestWin: fromSix ? fastestKept(games, false) : stored, fastestWin6: six };
}

/** Cleans up stored totals, filling anything missing or malformed. */
export function normalizeTotals(raw: unknown, games: GameRecord[], userId: string): PlayerTotals {
  if (!raw || typeof raw !== 'object') return totalsFromHistory(games, userId);
  const t = raw as Partial<PlayerTotals>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const triples = (raw: unknown): PlayerTotals['h2h'] => {
    const out: PlayerTotals['h2h'] = {};
    if (raw && typeof raw === 'object') {
      for (const [id, v] of Object.entries(raw)) {
        if (Array.isArray(v) && v.length === 3) out[id] = [num(v[0]), num(v[1]), num(v[2])];
      }
    }
    return out;
  };
  return {
    coWins: num(t.coWins),
    currentStreak: num(t.currentStreak),
    bestStreak: num(t.bestStreak),
    ...fastestBySize(t, games),
    comebacks: num(t.comebacks),
    nightGames: num(t.nightGames),
    earlyGames: num(t.earlyGames),
    bigGames: num(t.bigGames),
    seriesWins: num(t.seriesWins),
    opponents: Array.isArray(t.opponents) ? t.opponents.filter((o): o is string => typeof o === 'string').slice(0, MAX_TRACKED_OPPONENTS) : [],
    h2h: triples(t.h2h),
    // Files from before series head-to-head have none: it starts empty.
    seriesH2h: triples(t.seriesH2h),
  };
}

export function normalizeBotRecord(raw: unknown): BotRecord {
  const out: BotRecord = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const level of ['easy', 'normal', 'hard', 'lethal'] as BotLevel[]) {
    const v = (raw as Record<string, unknown>)[level];
    if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && n >= 0)) out[level] = [v[0], v[1]];
  }
  return out;
}

/** Badges for this account's current facts; returns the ids that are new. */
export function refreshBadges(user: User, at: number): string[] {
  user.badges ??= {};
  return awardBadges(
    user.badges,
    {
      gamesPlayed: user.gamesPlayed ?? user.games.length,
      gamesWon: user.gamesWon ?? user.games.filter((g) => g.won).length,
      totals: user.totals ?? emptyTotals(),
      botRecord: user.botRecord ?? {},
    },
    at
  );
}
