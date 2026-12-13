import { describe, expect, it } from 'vitest';
import type { PlayerState, SeriesState } from '../types';
import { MAX_SERIES_SCORES, newSeries, recordSeriesGame } from './series';

/** Just the fields the series reads from a seat. */
function seat(userId: string): PlayerState {
  return { userId, displayName: userId.toUpperCase(), guest: false, bot: null } as unknown as PlayerState;
}

/**
 * A best of 5 where Ann and Ben stay seated throughout while `leavers`
 * people each drop in for one game, win it, and leave: every leaver ends on
 * 1 point, below the target, so nobody is crowned.
 */
function seriesWithLeavers(leavers: number, series: SeriesState = newSeries('bo5')!): SeriesState {
  const ann = seat('ann');
  const ben = seat('ben');
  for (let i = 0; i < leavers; i++) {
    const guest = seat(`p${i}`);
    expect(recordSeriesGame(series, [ann, ben, guest], [guest.userId])).toBeNull();
  }
  return series;
}

describe('series table cap', () => {
  it('keeps the table within the cap when every leaver has a point, and keeps the seated rows', () => {
    const series = seriesWithLeavers(70);
    expect(series.games).toBe(70);
    expect(series.scores.length).toBeLessThanOrEqual(MAX_SERIES_SCORES);
    const ids = series.scores.map((s) => s.userId);
    expect(ids).toContain('ann');
    expect(ids).toContain('ben');
    // The newest leavers stay; the oldest ones made way.
    expect(ids).toContain('p69');
    expect(ids).not.toContain('p0');
    expect(series.championUserIds).toEqual([]);
  });

  it('drops leavers on 0 points before leavers with a point', () => {
    const series = newSeries('bo5')!;
    const ann = seat('ann');
    expect(recordSeriesGame(series, [ann, seat('p0')], ['p0'])).toBeNull();
    // Then 70 drop-ins who score nothing: each game goes to someone not at the
    // table, so it counts without giving Ann (or anyone here) a point.
    for (let i = 1; i <= 70; i++) expect(recordSeriesGame(series, [ann, seat(`p${i}`)], ['elsewhere'])).toBeNull();
    expect(series.scores.length).toBeLessThanOrEqual(MAX_SERIES_SCORES);
    const ids = series.scores.map((s) => s.userId);
    expect(ids).toContain('ann');
    expect(ids).toContain('p0');
    expect(ids).toContain('p70');
    expect(ids).not.toContain('p1');
  });
});
