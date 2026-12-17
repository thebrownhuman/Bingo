import { describe, expect, it } from 'vitest';
import { IST_OFFSET_MS, keysBetween, nextKey, parseKey, seasonEnd, seasonKeyOf, seasonLabel, seasonStart } from './season.time';

describe('season keys', () => {
  it('a season is the IST calendar month: the edge is 18:30 UTC on the last day', () => {
    expect(seasonKeyOf(Date.parse('2026-10-31T18:29:59.999Z'))).toBe('2026-10');
    expect(seasonKeyOf(Date.parse('2026-10-31T18:30:00.000Z'))).toBe('2026-11');
    // 23:59:59 IST on the 30th of November is still November; a second later is December.
    expect(seasonKeyOf(Date.parse('2026-11-30T23:59:59+05:30'))).toBe('2026-11');
    expect(seasonKeyOf(Date.parse('2026-12-01T00:00:00+05:30'))).toBe('2026-12');
  });

  it('a UTC date that is already the next IST day, or still the last one, lands in the IST month', () => {
    // 2026-11-30 20:00 UTC is already 01:30 on 1 December in India.
    expect(seasonKeyOf(Date.parse('2026-11-30T20:00:00Z'))).toBe('2026-12');
    // 2026-12-01 00:10 UTC is 05:40 IST on 1 December.
    expect(seasonKeyOf(Date.parse('2026-12-01T00:10:00Z'))).toBe('2026-12');
  });

  it('rolls the year over, in leap February and in the 31-day months', () => {
    expect(seasonKeyOf(Date.parse('2026-12-31T23:59:59+05:30'))).toBe('2026-12');
    expect(seasonKeyOf(Date.parse('2027-01-01T00:00:00+05:30'))).toBe('2027-01');
    expect(seasonKeyOf(Date.parse('2028-02-29T12:00:00+05:30'))).toBe('2028-02');
    expect(seasonEnd('2028-02') - seasonStart('2028-02')).toBe(29 * 24 * 3600 * 1000);
    expect(seasonEnd('2027-02') - seasonStart('2027-02')).toBe(28 * 24 * 3600 * 1000);
    expect(nextKey('2026-12')).toBe('2027-01');
    expect(nextKey('2026-01')).toBe('2026-02');
  });

  it('season start is midnight IST, and each season ends where the next begins', () => {
    expect(seasonStart('2026-11')).toBe(Date.UTC(2026, 10, 1) - IST_OFFSET_MS);
    expect(new Date(seasonStart('2026-11')).toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(seasonEnd('2026-11')).toBe(seasonStart('2026-12'));
  });

  it('accepts exactly YYYY-MM', () => {
    expect(parseKey('2026-11')).toEqual({ year: 2026, month: 11 });
    for (const bad of ['2026-13', '2026-00', '2026-1', '26-11', '2026-11-01', ' 2026-11', '2026/11', '0000-01', '', 'abc', null, undefined, 202611, {}]) {
      expect(parseKey(bad)).toBeNull();
    }
    expect(() => seasonStart('2026-13')).toThrow();
  });

  it('lists the keys between two seasons, both ends in', () => {
    expect(keysBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(keysBetween('2026-11', '2026-11')).toEqual(['2026-11']);
    expect(keysBetween('2026-12', '2026-11')).toEqual([]);
  });

  it('names a month in English, whatever the server timezone', () => {
    expect(seasonLabel('2026-11')).toBe('Nov 2026');
    expect(seasonLabel('2027-01')).toBe('Jan 2027');
  });
});
