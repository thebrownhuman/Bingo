import { HttpErrorResponse } from '@angular/common/http';
import {
  DEFAULT_NIGHT_SETTINGS,
  countsLine,
  fromLocalInput,
  nightCountdown,
  nightErrorMessage,
  nightSettingsLine,
  toGameNightEvent,
  toLocalInput,
} from './gamenight';

describe('game night helpers', () => {
  describe('local time inputs', () => {
    it('round-trips a moment through the datetime-local value', () => {
      const ms = new Date(2026, 11, 18, 21, 30).getTime();
      expect(toLocalInput(ms)).toBe('2026-12-18T21:30');
      expect(fromLocalInput('2026-12-18T21:30')).toBe(ms);
    });

    it('reads the value in the viewer\'s own time zone, not as UTC', () => {
      const local = fromLocalInput('2026-12-18T21:30')!;
      expect(new Date(local).getHours()).toBe(21);
      expect(new Date(local).getMinutes()).toBe(30);
    });

    it('refuses empty, malformed and impossible dates', () => {
      expect(fromLocalInput('')).toBeNull();
      expect(fromLocalInput('tomorrow')).toBeNull();
      expect(fromLocalInput('2026-02-31T10:00')).toBeNull();
      expect(fromLocalInput('2026-12-18')).toBeNull();
    });
  });

  describe('countdown', () => {
    const MIN = 60_000;
    it('is blank for a start more than 3 days away', () => {
      expect(nightCountdown(4 * 24 * 60 * MIN)).toBe('');
    });
    it('counts down in days, hours, minutes and seconds', () => {
      expect(nightCountdown(2 * 24 * 60 * MIN + 3 * 60 * MIN)).toBe('in 2d 3h');
      expect(nightCountdown(3 * 60 * MIN + 5 * MIN)).toBe('in 3h 05m');
      expect(nightCountdown(12 * MIN + 9_000)).toBe('in 12m 09s');
      expect(nightCountdown(45_000)).toBe('in 45s');
    });
    it('says now at and after the start', () => {
      expect(nightCountdown(0)).toBe('now');
      expect(nightCountdown(-5000)).toBe('now');
    });
  });

  it('sums up room settings in one line', () => {
    expect(nightSettingsLine(DEFAULT_NIGHT_SETTINGS)).toBe('5×5 · 30 s turns');
    expect(nightSettingsLine({ ...DEFAULT_NIGHT_SETTINGS, boardSize: 6, blind: true, teams: true, series: 'bo3', hints: 'three' })).toBe(
      '6×6 · Blind · Teams · Best of 3 · 30 s turns · 3 hints',
    );
    expect(nightSettingsLine({ ...DEFAULT_NIGHT_SETTINGS, speed: true })).toBe('5×5 · Speed');
  });

  it('sums up the answers', () => {
    expect(countsLine({ pending: 3, yes: 2, maybe: 1, no: 1 })).toBe('2 yes · 1 maybe · 1 no · 3 waiting');
    expect(countsLine({ pending: 0, yes: 0, maybe: 0, no: 0 })).toBe('No one invited');
  });

  describe('server messages', () => {
    it("uses the server's own error message", () => {
      const err = new HttpErrorResponse({ status: 400, error: { error: { message: 'Pick a start within the next 30 days.' } } });
      expect(nightErrorMessage(err)).toBe('Pick a start within the next 30 days.');
    });
    it('falls back for anything else', () => {
      expect(nightErrorMessage(new HttpErrorResponse({ status: 500 }), 'Oops')).toBe('Oops');
      expect(nightErrorMessage(new HttpErrorResponse({ status: 0 }))).toContain('Not connected');
      expect(nightErrorMessage('x', 'Oops')).toBe('Oops');
    });
  });

  describe('socket event', () => {
    it('accepts a well-formed payload and drops anything else', () => {
      expect(toGameNightEvent({ id: 'a', kind: 'invited', message: 'Hi', serverNow: 5 })).toEqual({ id: 'a', kind: 'invited', message: 'Hi', serverNow: 5 });
      expect(toGameNightEvent(null)).toBeNull();
      expect(toGameNightEvent({ id: 1, kind: 'invited', message: '' })).toBeNull();
      expect(toGameNightEvent('x')).toBeNull();
    });
  });
});
