/**
 * Series play: a room plays best of 3 or best of 5 across rematches, with a
 * running score and a crown for the winner. The host picks it in setup with
 * the room settings (`party:settings` `{ series }`); the engine counts every
 * finished game (`recordSeriesGame`) and tells `onSeriesEnded` listeners when
 * a series is won, so lifetime records can be kept elsewhere.
 *
 * Pure functions over `SeriesState`: no timers, no I/O.
 */
import { PlayerState, PublicSeries, PublicSeriesScore, SERIES_SETTINGS, SeriesScore, SeriesSetting, SeriesState } from '../types';

export const SERIES_SETTING_ERROR = 'Series must be off, best of 3 or best of 5.';
export const SERIES_LOCKED_ERROR = 'A series is under way: you can change it once the series is over.';

/** Rows a series keeps at most; past it, the oldest 0-point leavers go first. Far above any real room (8 seats). */
export const MAX_SERIES_SCORES = 64;

/** What a won series hands to `gameEngine.onSeriesEnded` listeners (for lifetime records, head-to-head and so on). */
export interface SeriesResult {
  roomCode: string;
  bestOf: 3 | 5;
  /** Games it took. */
  games: number;
  /** One, or several co-champions who reached the target on the same game. */
  championUserIds: string[];
  /** Every row of the final table (copies), points first. Guests and bots are flagged: they have no account. */
  standings: SeriesScore[];
  /** A bot played at least one seat of the final game. */
  practice: boolean;
  /** Epoch ms. */
  endedAt: number;
}

export function isSeriesSetting(value: unknown): value is SeriesSetting {
  return SERIES_SETTINGS.includes(value as SeriesSetting);
}

/** Wins needed: 2 of 3, 3 of 5. */
export function seriesTarget(bestOf: 3 | 5): number {
  return Math.floor(bestOf / 2) + 1;
}

export function seriesSettingOf(series: SeriesState | null | undefined): SeriesSetting {
  if (!series) return 'off';
  return series.bestOf === 3 ? 'bo3' : 'bo5';
}

/** A fresh series for this setting, or null for off. */
export function newSeries(setting: SeriesSetting): SeriesState | null {
  if (setting === 'off') return null;
  return { bestOf: setting === 'bo3' ? 3 : 5, games: 0, scores: [], championUserIds: [] };
}

export function isSeriesOver(series: SeriesState | null | undefined): boolean {
  return !!series && series.championUserIds.length > 0;
}

/** Between series: nothing played yet, or the last one is won. Off counts as between. */
export function canChangeSeries(series: SeriesState | null | undefined): boolean {
  return !series || series.games === 0 || isSeriesOver(series);
}

function rowFor(series: SeriesState, player: PlayerState): SeriesScore {
  let row = series.scores.find((s) => s.userId === player.userId);
  if (!row) {
    row = { userId: player.userId, displayName: player.displayName, points: 0, guest: player.guest, bot: player.bot !== null };
    series.scores.push(row);
  }
  row.displayName = player.displayName;
  return row;
}

/**
 * Keeps the table within MAX_SERIES_SCORES by dropping rows of people no
 * longer seated: fewest points first (so 0-point rows go before any with a
 * point), oldest first among equals. Seated players and champions are never
 * dropped. Seats are capped well below the table size, so this always fits.
 */
function prune(series: SeriesState, seated: Set<string>): void {
  const champions = new Set(series.championUserIds);
  while (series.scores.length > MAX_SERIES_SCORES) {
    let drop = -1;
    series.scores.forEach((s, i) => {
      if (seated.has(s.userId) || champions.has(s.userId)) return;
      if (drop === -1 || s.points < series.scores[drop].points) drop = i;
    });
    if (drop === -1) return;
    series.scores.splice(drop, 1);
  }
}

/**
 * Counts one finished game: every seat that took part gets a row (quitters
 * included, at their score), each winner gets a point, and the series ends
 * when someone reaches the target. Returns who won the series when this game
 * decided it, else null. A series already over counts nothing.
 */
export function recordSeriesGame(
  series: SeriesState,
  participants: PlayerState[],
  winnerUserIds: string[]
): { championUserIds: string[] } | null {
  if (isSeriesOver(series) || winnerUserIds.length === 0) return null;
  series.games += 1;
  for (const player of participants) {
    const row = rowFor(series, player);
    if (winnerUserIds.includes(player.userId)) row.points += 1;
  }
  prune(series, new Set(participants.map((p) => p.userId)));
  const target = seriesTarget(series.bestOf);
  const champions = series.scores.filter((s) => s.points >= target).map((s) => s.userId);
  if (champions.length === 0) return null;
  series.championUserIds = champions;
  return { championUserIds: [...champions] };
}

function byPoints<T extends { points: number }>(rows: T[]): T[] {
  // Array.prototype.sort is stable, so equal points keep first-played order.
  return [...rows].sort((a, b) => b.points - a.points);
}

/** The table every player sees. Seated players with no row yet show at 0 while the series runs. */
export function publicSeries(series: SeriesState | null | undefined, players: Map<string, PlayerState>): PublicSeries | null {
  if (!series) return null;
  const over = isSeriesOver(series);
  const rows: PublicSeriesScore[] = series.scores.map((s) => {
    const seat = players.get(s.userId);
    return {
      userId: s.userId,
      displayName: seat ? seat.displayName : s.displayName,
      points: s.points,
      left: !seat || seat.quit,
      guest: s.guest,
      bot: s.bot,
    };
  });
  if (!over) {
    for (const seat of players.values()) {
      if (series.scores.some((s) => s.userId === seat.userId)) continue;
      rows.push({ userId: seat.userId, displayName: seat.displayName, points: 0, left: seat.quit, guest: seat.guest, bot: seat.bot !== null });
    }
  }
  return {
    bestOf: series.bestOf,
    target: seriesTarget(series.bestOf),
    games: series.games,
    scores: byPoints(rows),
    championUserIds: [...series.championUserIds],
  };
}

export function seriesResult(roomCode: string, series: SeriesState, practice: boolean, endedAt: number): SeriesResult {
  return {
    roomCode,
    bestOf: series.bestOf,
    games: series.games,
    championUserIds: [...series.championUserIds],
    standings: byPoints(series.scores.map((s) => ({ ...s }))),
    practice,
    endedAt,
  };
}

/** "the series to best of 3" / "the series to off", for the settings notice. */
export function describeSeriesSetting(setting: SeriesSetting): string {
  return `the series to ${setting === 'off' ? 'off' : `best of ${setting === 'bo3' ? 3 : 5}`}`;
}
