import { describe, expect, it } from 'vitest';
import { buildGameNightIcs, gameNightLink, icsDateTime, icsEscape, icsFold } from './ics';

const night = { id: 'abc-123', title: 'Friday bingo', startsAt: Date.UTC(2026, 11, 18, 15, 30, 0), hostName: 'Hana', roomCode: null };
const NOW = Date.UTC(2026, 11, 15, 9, 5, 7);
const BASE = 'https://bingo.example.com/bingo/';

const unfold = (text: string): string => text.replace(/\r\n /g, '');
const lines = (text: string): string[] => unfold(text).split('\r\n').filter(Boolean);

describe('game night calendar file', () => {
  it('writes the start in UTC, the stamp, and an end an hour later', () => {
    const ics = buildGameNightIcs(night, BASE, NOW);
    expect(ics).toContain('DTSTART:20261218T153000Z\r\n');
    expect(ics).toContain('DTEND:20261218T163000Z\r\n');
    expect(ics).toContain('DTSTAMP:20261215T090507Z\r\n');
    expect(ics).not.toMatch(/DTSTART;TZID/);
  });

  it('is a complete VCALENDAR with CRLF line ends and one event', () => {
    const ics = buildGameNightIcs(night, BASE, NOW);
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).not.toMatch(/[^\r]\n/);
    expect(ics).toContain('UID:gamenight-abc-123@bingo-party\r\n');
  });

  it('has an alarm 15 minutes before', () => {
    const ics = buildGameNightIcs(night, BASE, NOW);
    expect(ics).toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\n');
    expect(ics.indexOf('BEGIN:VALARM')).toBeLessThan(ics.indexOf('END:VEVENT'));
  });

  it('links to the lobby before the room is open and to the join link after', () => {
    expect(lines(buildGameNightIcs(night, BASE, NOW))).toContain('URL:https://bingo.example.com/bingo/lobby');
    const open = buildGameNightIcs({ ...night, roomCode: 'AB12' }, BASE, NOW);
    expect(lines(open)).toContain('URL:https://bingo.example.com/bingo/join/AB12');
    expect(unfold(open)).toContain('Room AB12 is open');
  });

  it('names the event from the title, or the host when there is none', () => {
    expect(lines(buildGameNightIcs(night, BASE, NOW))).toContain('SUMMARY:Bingo: Friday bingo');
    expect(lines(buildGameNightIcs({ ...night, title: ' ' }, BASE, NOW))).toContain('SUMMARY:Bingo game night with Hana');
  });

  it('escapes commas, semicolons, backslashes and line breaks', () => {
    expect(icsEscape('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    expect(lines(buildGameNightIcs({ ...night, title: 'Ana, Ben; Cy' }, BASE, NOW))).toContain('SUMMARY:Bingo: Ana\\, Ben\\; Cy');
  });

  it('folds long lines at 75 octets and never splits a character', () => {
    const long = buildGameNightIcs({ ...night, title: 'é'.repeat(55) }, BASE, NOW);
    for (const physical of long.split('\r\n')) expect(new TextEncoder().encode(physical).length).toBeLessThanOrEqual(75);
    expect(lines(long).find((l) => l.startsWith('SUMMARY:'))).toBe(`SUMMARY:Bingo: ${'é'.repeat(55)}`);
    expect(icsFold('short')).toBe('short');
  });

  it('formats times without separators or milliseconds', () => {
    expect(icsDateTime(Date.UTC(2027, 0, 2, 3, 4, 5, 678))).toBe('20270102T030405Z');
  });

  it('builds links from a base with or without a trailing slash', () => {
    expect(gameNightLink('https://x.test/bingo')).toBe('https://x.test/bingo/lobby');
    expect(gameNightLink('https://x.test/bingo/', 'ab 1')).toBe('https://x.test/bingo/join/ab%201');
  });
});
