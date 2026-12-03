import { TestBed } from '@angular/core/testing';
import { SoundService } from './sound.service';

describe('SoundService', () => {
  const KEY = 'bingo-party-muted';

  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => localStorage.removeItem(KEY));

  it('reads and persists the mute flag', () => {
    localStorage.setItem(KEY, '1');
    const svc = TestBed.inject(SoundService);
    expect(svc.muted()).toBeTrue();
    svc.toggleMute();
    expect(svc.muted()).toBeFalse();
    expect(localStorage.getItem(KEY)).toBe('0');
  });

  it('never throws, even when muted or without AudioContext', () => {
    const svc = TestBed.inject(SoundService);
    const w = window as unknown as Record<string, unknown>;
    const saved = [w['AudioContext'], w['webkitAudioContext']];
    w['AudioContext'] = undefined;
    w['webkitAudioContext'] = undefined;
    try {
      expect(() => {
        svc.yourTurn();
        svc.numberCalled();
        svc.lineCompleted();
        svc.win();
        svc.lose();
      }).not.toThrow();
    } finally {
      [w['AudioContext'], w['webkitAudioContext']] = saved;
    }
    svc.setMuted(true);
    expect(() => svc.win()).not.toThrow();
  });

  it('does not vibrate when muted', () => {
    const svc = TestBed.inject(SoundService);
    svc.setMuted(true);
    if (typeof navigator.vibrate === 'function') {
      const spy = spyOn(navigator, 'vibrate').and.returnValue(true);
      svc.yourTurn();
      expect(spy).not.toHaveBeenCalled();
    } else {
      expect(() => svc.yourTurn()).not.toThrow();
    }
  });
});
