import { seasonBadgeOf, seasonMonthName, parseSeasonKey } from './season-label';
import { MESSAGES } from '../../i18n/messages';

describe('season labels', () => {
  it('names the month with Intl in the chosen language', () => {
    expect(seasonMonthName('2026-11', 'en')).toBe('November 2026');
    expect(seasonMonthName('2026-11', 'en', 'short')).toBe('Nov 2026');
    expect(seasonMonthName('2026-11', 'hi')).toBe('नवंबर 2026');
    expect(seasonMonthName('2027-01', 'hi')).toContain('जनवरी');
  });

  it('is not moved into a neighbouring month by the viewer timezone', () => {
    for (const key of ['2026-01', '2026-12', '2028-02']) {
      expect(seasonMonthName(key, 'en')).toContain(['January', 'December', 'February'][['2026-01', '2026-12', '2028-02'].indexOf(key)]);
    }
  });

  it('parses keys strictly', () => {
    expect(parseSeasonKey('2026-11')).toEqual({ year: 2026, month: 11 });
    expect(parseSeasonKey('2026-13')).toBeNull();
    expect(parseSeasonKey('nov')).toBeNull();
    expect(seasonMonthName('junk', 'en')).toBe('junk');
  });

  it('recognises season badge ids and no other', () => {
    expect(seasonBadgeOf('season-2026-11-1')).toEqual({ key: '2026-11', place: 1 });
    expect(seasonBadgeOf('season-2026-11-3')).toEqual({ key: '2026-11', place: 3 });
    expect(seasonBadgeOf('season-2026-11-4')).toBeNull();
    expect(seasonBadgeOf('first-bingo')).toBeNull();
  });

  it('has English and Hindi for every season badge place', () => {
    for (const place of [1, 2, 3] as const) {
      const msg = MESSAGES[`badge.season-${place}.name`];
      expect(msg.en).toContain('{month}');
      expect(msg.hi).toContain('{month}');
    }
  });
});
