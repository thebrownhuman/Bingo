import { describe, expect, it } from 'vitest';
import { DAILY_LAUNCH_DAY, addDays, dailyNumber, dayStartMs, isDay, istDay, nextDayStartMs, streakFrom, weekday } from './daily.calendar';

describe('the IST day', () => {
  it('changes at 00:00 IST, which is 18:30 UTC the evening before', () => {
    const boundary = Date.parse('2026-12-13T18:30:00.000Z');
    expect(istDay(boundary - 1)).toBe('2026-12-13');
    expect(istDay(boundary)).toBe('2026-12-14');
    expect(dayStartMs('2026-12-14')).toBe(boundary);
  });

  it('is already tomorrow in India while it is still today in UTC', () => {
    expect(istDay(Date.parse('2026-12-31T20:00:00Z'))).toBe('2027-01-01');
    expect(istDay(Date.parse('2026-12-31T18:00:00Z'))).toBe('2026-12-31');
  });

  it('counts down to the next 00:00 IST', () => {
    const now = Date.parse('2026-12-13T12:00:00Z'); // 17:30 IST
    expect(nextDayStartMs(now)).toBe(Date.parse('2026-12-13T18:30:00Z'));
    // Exactly at midnight IST the next daily is a full day away.
    const midnight = Date.parse('2026-12-13T18:30:00Z');
    expect(nextDayStartMs(midnight)).toBe(midnight + 24 * 3600_000);
  });

  it('numbers dailies from launch and knows weekdays', () => {
    expect(dailyNumber(DAILY_LAUNCH_DAY)).toBe(1);
    expect(dailyNumber(addDays(DAILY_LAUNCH_DAY, 41))).toBe(42);
    expect(weekday('2026-12-13')).toBe(0); // a Sunday
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('accepts only real dates', () => {
    expect(isDay('2026-12-13')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-1-3')).toBe(false);
    expect(isDay(20261213)).toBe(false);
  });
});

describe('streak math', () => {
  const today = '2026-12-20';

  it('is zero with no attempts', () => {
    expect(streakFrom([], today)).toEqual({ current: 0, best: 0, lastDay: null });
  });

  it('counts days in a row ending today', () => {
    expect(streakFrom(['2026-12-18', '2026-12-19', '2026-12-20'], today)).toMatchObject({ current: 3, best: 3, lastDay: '2026-12-20' });
  });

  it('stays alive until today is played', () => {
    expect(streakFrom(['2026-12-18', '2026-12-19'], today).current).toBe(2);
  });

  it('breaks once a whole day is missed, but keeps the best run', () => {
    const s = streakFrom(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-17', '2026-12-18'], today);
    expect(s).toMatchObject({ current: 0, best: 4, lastDay: '2026-12-18' });
  });

  it('runs across month and year ends, ignoring duplicates and order', () => {
    const s = streakFrom(['2027-01-01', '2026-12-31', '2026-12-30', '2026-12-31'], '2027-01-01');
    expect(s).toMatchObject({ current: 3, best: 3 });
  });
});
