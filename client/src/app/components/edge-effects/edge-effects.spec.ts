import { WritableSignal, signal } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { EffectsSettingsService } from '../../core/effects-settings.service';
import { HapticsService } from '../../core/haptics.service';
import { PublicPartyState, PublicPlayer } from '../../core/models';
import { SoundService } from '../../core/sound.service';
import { FakeWindow, fakeWindow } from '../../core/testing/fake-window';
import { ToastService } from '../../ui/toast.service';
import { EdgeEffects, SPARK_MS } from './edge-effects';

const LAYOUT = Array.from({ length: 25 }, (_, i) => i + 1);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
/** Four lines on LAYOUT; 13 would make the fifth. */
const FOUR_LINES = [...range(1, 10), 11, 16, 21, 12, 17, 22];

const player = (userId: string, linesCompleted: number, over: Partial<PublicPlayer> = {}): PublicPlayer => ({
  userId,
  displayName: userId === 'ben' ? 'Ben' : userId,
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted,
  quit: false,
  ...over,
});

function party(called: number[], players: PublicPlayer[], over: Partial<PublicPartyState> = {}): PublicPartyState {
  return {
    roomCode: 'ROOM',
    adminUserId: 'me',
    status: 'in_progress',
    maxPlayers: 8,
    players,
    currentTurnUserId: 'ben',
    calledNumbers: called,
    calls: called.map((number, i) => ({ number, byUserId: 'ben', auto: false, at: i })),
    winnerUserIds: [],
    turnEndsAt: 1,
    yourLayout: LAYOUT,
    ...over,
  };
}

describe('EdgeEffects', () => {
  let state: WritableSignal<PublicPartyState | null>;
  let myClock: WritableSignal<boolean>;
  let secondsLeft: WritableSignal<number | null>;
  let toasts: jasmine.SpyObj<ToastService>;
  let sound: jasmine.SpyObj<SoundService>;
  let haptics: jasmine.SpyObj<HapticsService>;
  let browser: FakeWindow;
  let fx: EdgeEffects;

  function setup(options: { reducedMotion?: boolean; level?: 'full' | 'reduced' | 'off' } = {}): void {
    state = signal(null);
    myClock = signal(false);
    secondsLeft = signal(null);
    browser = fakeWindow({ reducedMotion: options.reducedMotion });
    toasts = jasmine.createSpyObj<ToastService>('ToastService', ['warn', 'dismiss']);
    sound = jasmine.createSpyObj<SoundService>('SoundService', ['tick']);
    haptics = jasmine.createSpyObj<HapticsService>('HapticsService', ['oneAway', 'tick']);
    TestBed.configureTestingModule({
      providers: [
        { provide: BROWSER_WINDOW, useValue: browser.win },
        { provide: ToastService, useValue: toasts },
        { provide: SoundService, useValue: sound },
        { provide: HapticsService, useValue: haptics },
      ],
    });
    if (options.level) TestBed.inject(EffectsSettingsService).setLevel(options.level);
    fx = TestBed.runInInjectionContext(() => new EdgeEffects({ state, meId: signal('me'), myClock, secondsLeft }));
    TestBed.tick();
  }

  function show(s: PublicPartyState | null): void {
    state.set(s);
    TestBed.tick();
  }

  it('marks one away from my own board, with the winning cells, and buzzes once', () => {
    setup();
    show(party(range(1, 10), [player('me', 2), player('ben', 0)]));
    expect(fx.oneAway()).toBeNull();
    show(party(FOUR_LINES, [player('me', 4), player('ben', 0)]));
    expect(fx.oneAway()!.numbers).toEqual([13]);
    expect([...fx.nearCells()]).toEqual([4, 8, 12, 16, 20]);
    expect([...fx.keyCells()]).toEqual([12]);
    expect(haptics.oneAway).toHaveBeenCalledTimes(1);
    show(party([...FOUR_LINES, 25], [player('me', 4), player('ben', 0)]));
    expect(haptics.oneAway).toHaveBeenCalledTimes(1);
  });

  it('does not buzz for one away on the first state seen (a reload), nor for a player who quit', () => {
    setup();
    show(party(FOUR_LINES, [player('me', 4), player('ben', 0)]));
    expect(fx.oneAway()).not.toBeNull();
    expect(haptics.oneAway).not.toHaveBeenCalled();
    show(party(FOUR_LINES, [player('me', 4, { quit: true }), player('ben', 0)]));
    expect(fx.oneAway()).toBeNull();
  });

  it('toasts a rival reaching 4 lines once per game, and marks their row', () => {
    setup();
    show(party([1, 2], [player('me', 0), player('ben', 3)]));
    show(party([1, 2, 3], [player('me', 0), player('ben', 4)]));
    expect(toasts.warn).toHaveBeenCalledOnceWith('Ben has 4 lines!', jasmine.objectContaining({ detail: 'One more line and they win.' }));
    expect(fx.hotIds()).toEqual(['ben']);
    show(party([1, 2, 3, 4], [player('me', 1), player('ben', 4)]));
    show(party([1, 2, 3, 4, 5], [player('me', 1), player('ben', 4)]));
    expect(toasts.warn).toHaveBeenCalledTimes(1);
    // Next game: told again.
    show(party([], [player('me', 0), player('ben', 0)], { status: 'setup' }));
    expect(fx.hotIds()).toEqual([]);
    show(party([], [player('me', 0), player('ben', 0)]));
    show(party([1], [player('me', 0), player('ben', 4)]));
    expect(toasts.warn).toHaveBeenCalledTimes(2);
  });

  it('takes its rival toasts away when the game ends, and adds none on the results', () => {
    setup();
    toasts.warn.and.returnValues(7, 8);
    const players = (ben: number, cara: number) => [player('me', 1), player('ben', ben), player('cara', cara)];
    show(party([1, 2], players(3, 3)));
    show(party([1, 2, 3], players(4, 3)));
    expect(toasts.warn).toHaveBeenCalledTimes(1);

    // The game ends on the next call: Ben wins, Cara reaches 4 lines in the same call.
    show(party([1, 2, 3, 4], players(5, 4), { status: 'finished', winnerUserIds: ['ben'] }));
    expect(toasts.dismiss).toHaveBeenCalledOnceWith(7);
    expect(toasts.warn).toHaveBeenCalledTimes(1);
    show(party([1, 2, 3, 4], players(5, 4), { status: 'finished', winnerUserIds: ['ben'] }));
    expect(toasts.warn).toHaveBeenCalledTimes(1);
    expect(toasts.dismiss).toHaveBeenCalledTimes(1);
  });

  it('takes its rival toasts away when I leave the room mid-game', () => {
    setup();
    toasts.warn.and.returnValue(3);
    show(party([1], [player('me', 0), player('ben', 3)]));
    show(party([1, 2], [player('me', 0), player('ben', 4)]));
    show(null);
    expect(toasts.dismiss).toHaveBeenCalledOnceWith(3);
  });

  it('never toasts my own 4 lines', () => {
    setup();
    show(party([1], [player('me', 3), player('ben', 0)]));
    show(party([1, 2], [player('me', 4), player('ben', 0)]));
    expect(toasts.warn).not.toHaveBeenCalled();
    expect(fx.hotIds()).toEqual([]);
  });

  it('sparkles a line I just finished, then stops', fakeAsync(() => {
    setup();
    show(party(range(1, 4), [player('me', 0), player('ben', 0)]));
    show(party(range(1, 5), [player('me', 1), player('ben', 0)]));
    expect([...fx.sparkCells()]).toEqual([0, 1, 2, 3, 4]);
    tick(SPARK_MS);
    expect(fx.sparkCells().size).toBe(0);
  }));

  it('ticks softly in the last 5 seconds of my turn, with a buzz at 3', () => {
    setup();
    show(party([1], [player('me', 0), player('ben', 0)], { currentTurnUserId: 'me' }));
    myClock.set(true);
    for (const s of [7.2, 6.1, 5.4, 4.9, 4.2, 3.1, 2.5, 1.4, 0.3, 0]) {
      secondsLeft.set(s);
      TestBed.tick();
    }
    // 6, 5, 4, 3, 2, 1 seen once each; ticks for 5..1, warm meanwhile.
    expect(sound.tick).toHaveBeenCalledTimes(5);
    expect(haptics.tick).toHaveBeenCalledTimes(1);
    expect(fx.clockWarm()).toBeFalse(); // 0: over
    secondsLeft.set(2);
    TestBed.tick();
    expect(fx.clockWarm()).toBeTrue();
  });

  it('stays quiet on the clock when it is not my turn or the tab is hidden', () => {
    setup();
    show(party([1], [player('me', 0), player('ben', 0)]));
    secondsLeft.set(4);
    TestBed.tick();
    expect(fx.clockWarm()).toBeFalse();
    myClock.set(true);
    browser.setVisibility('hidden');
    TestBed.tick();
    expect(fx.clockWarm()).toBeTrue();
    expect(sound.tick).not.toHaveBeenCalled();
  });

  describe('Reduced', () => {
    it('keeps the toast, the buzz and the ticks, but no sparkle', fakeAsync(() => {
      setup({ reducedMotion: true });
      expect(fx.level()).toBe('reduced');
      show(party(range(1, 4), [player('me', 0), player('ben', 3)]));
      show(party(range(1, 5), [player('me', 1), player('ben', 4)]));
      expect(fx.sparkCells().size).toBe(0);
      expect(toasts.warn).toHaveBeenCalledTimes(1);
      expect(fx.hotIds()).toEqual(['ben']);
      show(party(FOUR_LINES, [player('me', 4), player('ben', 4)]));
      expect(haptics.oneAway).toHaveBeenCalledTimes(1);
      myClock.set(true);
      secondsLeft.set(4);
      TestBed.tick();
      expect(sound.tick).toHaveBeenCalledTimes(1);
      tick(SPARK_MS);
    }));
  });

  describe('Off', () => {
    it('shows and plays none of it, but still knows I am one away', () => {
      setup({ level: 'off' });
      show(party(range(1, 10), [player('me', 2), player('ben', 3)]));
      show(party(FOUR_LINES, [player('me', 4), player('ben', 4)]));
      expect(fx.oneAway()).not.toBeNull();
      expect(toasts.warn).not.toHaveBeenCalled();
      expect(haptics.oneAway).not.toHaveBeenCalled();
      expect(fx.hotIds()).toEqual([]);
      myClock.set(true);
      secondsLeft.set(3);
      TestBed.tick();
      expect(fx.clockWarm()).toBeFalse();
      expect(sound.tick).not.toHaveBeenCalled();
    });
  });
});
