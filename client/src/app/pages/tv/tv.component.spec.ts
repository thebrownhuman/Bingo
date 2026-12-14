import { Injectable, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CONFETTI_LOADER } from '../../core/confetti.service';
import { SoundService } from '../../core/sound.service';
import { TvEndReason, TvPlayer, TvReaction, TvState } from '../../core/tv';
import { WakeLockService } from '../../core/wake-lock.service';
import { TvComponent } from './tv.component';
import { TvSocketService } from './tv-socket.service';

@Injectable()
class FakeTvSocket {
  readonly code = signal<string | null>(null);
  readonly state = signal<TvState | null>(null);
  readonly ended = signal<TvEndReason | null>(null);
  readonly connected = signal(true);
  readonly clockOffset = signal(0);
  readonly reactions = signal<TvReaction[]>([]);
  readonly busy = signal(false);
  readonly connect = jasmine.createSpy('connect');
  newCode(): void {}
}

const player = (userId: string, over: Partial<TvPlayer> = {}): TvPlayer => ({
  userId,
  displayName: userId.toUpperCase(),
  ready: true,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
  guest: false,
  bot: null,
  ...over,
});

function room(over: Partial<TvState> = {}): TvState {
  return {
    roomCode: '7K4P',
    adminUserId: 'maya',
    status: 'in_progress',
    maxPlayers: 8,
    settings: { turnSeconds: 30, botSpeed: 'normal' },
    players: [player('maya'), player('ben')],
    currentTurnUserId: 'ben',
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    practice: false,
    hostLeft: false,
    autoStartAt: null,
    autoStartHeld: false,
    serverNow: Date.now(),
    ...over,
  };
}

describe('TvComponent', () => {
  let fixture: ComponentFixture<TvComponent>;
  let tv: FakeTvSocket;
  let el: HTMLElement;
  let hold: jasmine.Spy;
  let sound: jasmine.SpyObj<SoundService>;

  beforeEach(() => {
    sound = jasmine.createSpyObj<SoundService>('SoundService', ['numberCalled', 'win', 'setMuted', 'playerJoined']);
    TestBed.configureTestingModule({
      providers: [
        { provide: SoundService, useValue: sound },
        { provide: CONFETTI_LOADER, useValue: () => new Promise(() => undefined) },
      ],
    });
    TestBed.overrideComponent(TvComponent, { set: { providers: [{ provide: TvSocketService, useClass: FakeTvSocket }] } });
    hold = spyOn(TestBed.inject(WakeLockService), 'hold');
    fixture = TestBed.createComponent(TvComponent);
    tv = fixture.debugElement.injector.get(TvSocketService) as unknown as FakeTvSocket;
    el = fixture.nativeElement;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const settle = async () => {
    fixture.detectChanges();
    // Not whenStable: the TV's clock ticks on an interval, so the page is never "stable".
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  };

  it('connects, keeps the screen on, goes dark, and shows the pairing code with its QR', async () => {
    expect(tv.connect).toHaveBeenCalled();
    expect(hold).toHaveBeenCalledWith(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    tv.code.set('ABCD2345');
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    fixture.detectChanges();
    expect(text('.js-tv-code')).toBe('ABCD 2345');
    expect(el.querySelector('.js-tv-pair-qr')!.getAttribute('data-qr-text')).toBe(new URL('tv/pair/ABCD2345', document.baseURI).href);
  });

  it('says why the last pairing ended', async () => {
    tv.ended.set('unpaired');
    tv.code.set('ABCD2345');
    await settle();
    expect(text('.js-tv-ended')).toContain('stopped showing');
  });

  it('shows setup: room code, who is ready and the auto-start countdown', async () => {
    tv.state.set(room({ status: 'setup', currentTurnUserId: null, players: [player('maya'), player('ben', { ready: false })], autoStartAt: Date.now() + 7_400 }));
    await settle();
    expect(text('.js-tv-setup')).toContain('7K4P');
    expect(text('.js-tv-setup')).toContain('✓ Ready');
    expect(text('.js-tv-setup')).toContain('Arranging…');
    expect(text('.js-tv-setup-status')).toMatch(/Starting in [78]/);
  });

  it('shows the last call huge, the called grid, whose turn it is and who is one line away', async () => {
    tv.state.set(
      room({
        calledNumbers: [3, 17],
        calls: [
          { number: 3, byUserId: 'maya', auto: false, at: 1 },
          { number: 17, byUserId: 'maya', auto: true, at: 2 },
        ],
        players: [player('maya', { linesCompleted: 4 }), player('ben', { linesCompleted: 1 })],
        turnEndsAt: Date.now() + 20_000,
      }),
    );
    await settle();
    expect(text('.js-tv-last')).toBe('17');
    expect(text('.tv-call__by')).toBe('Auto-called for MAYA');
    expect(el.querySelectorAll('.js-tv-grid .is-called').length).toBe(2);
    expect(el.querySelector('.js-tv-grid .is-last')!.textContent!.trim()).toBe('17');
    expect(text('.js-tv-turn')).toContain('BEN');
    expect(el.querySelectorAll('.js-tv-near').length).toBe(1);
    expect(el.querySelectorAll('.js-tv-players .tv-l.is-lit').length).toBe(5);
  });

  it('hides every count in a Blind game until it ends, then shows them', async () => {
    tv.state.set(
      room({
        settings: { turnSeconds: 30, botSpeed: 'normal', blind: true },
        calledNumbers: [3],
        calls: [{ number: 3, byUserId: 'maya', auto: false, at: 1 }],
        players: [player('maya', { linesCompleted: null }), player('ben', { linesCompleted: null })],
      }),
    );
    await settle();
    expect(text('.js-tv-last')).toBe('3');
    expect(text('.js-tv-blind')).toBe('Blind mode · lines show at the end');
    expect(el.querySelectorAll('.js-tv-lines-hidden').length).toBe(2);
    expect(el.querySelector('.js-tv-lines-hidden')!.getAttribute('aria-label')).toBe('Lines hidden until the end');
    expect(el.querySelectorAll('.js-tv-players .tv-l.is-lit').length).toBe(0);
    expect(el.querySelectorAll('.js-tv-near').length).toBe(0);

    tv.state.set(
      room({
        status: 'finished',
        settings: { turnSeconds: 30, botSpeed: 'normal', blind: true },
        currentTurnUserId: null,
        winnerUserIds: ['maya'],
        players: [player('maya', { linesCompleted: 5 }), player('ben', { linesCompleted: 3 })],
      }),
    );
    await settle();
    expect(el.querySelector('.js-tv-blind')).toBeNull();
    expect(el.querySelectorAll('.js-tv-lines-hidden').length).toBe(0);
  });

  it('celebrates co-winners', async () => {
    tv.state.set(room({ status: 'finished', currentTurnUserId: null, winnerUserIds: ['maya', 'ben'], calledNumbers: [1, 2, 3] }));
    await settle();
    expect(text('.js-tv-win')).toContain('Co-winners');
    expect(el.querySelectorAll('.js-tv-winner').length).toBe(2);
  });

  it('shows teams: each player in their colour, and the winning team named', async () => {
    const players = [player('maya', { team: 'red' }), player('ben', { team: 'blue' }), player('cat', { team: 'red' })];
    tv.state.set(room({ teams: true, players }));
    await settle();
    expect(Array.from(el.querySelectorAll('.js-tv-team')).map((t) => t.textContent)).toEqual(['Red', 'Blue', 'Red']);
    expect(Array.from(el.querySelectorAll<HTMLElement>('.tv-p')).map((p) => p.dataset['team'])).toEqual(['red', 'blue', 'red']);

    tv.state.set(room({ teams: true, players, status: 'finished', currentTurnUserId: null, winnerUserIds: ['maya', 'cat'], finisherUserIds: ['cat'], calledNumbers: [1, 2, 3] }));
    await settle();
    expect(text('.js-tv-win-title')).toBe('Red team wins');
    expect(text('.js-tv-win-sub')).toBe('CAT got BINGO after 3 calls');
    expect(el.querySelectorAll('.js-tv-winner').length).toBe(2);

    tv.state.set(room({ teams: true, players, status: 'finished', currentTurnUserId: null, winnerUserIds: ['maya', 'ben', 'cat'], finisherUserIds: ['maya', 'ben'], calledNumbers: [1, 2, 3] }));
    await settle();
    expect(text('.js-tv-win-title')).toBe("It's a draw");
  });

  it('floats reactions with the sender name', async () => {
    tv.state.set(room());
    tv.reactions.set([{ id: 1, userId: 'ben', displayName: 'BEN', emoji: 'fire' }]);
    await settle();
    expect(text('.js-tv-reaction')).toBe('🔥BEN');
  });

  it('stays silent until the TV is unmuted with a click', async () => {
    tv.state.set(room({ calledNumbers: [3] }));
    await settle();
    tv.state.set(room({ calledNumbers: [3, 4] }));
    await settle();
    expect(sound.numberCalled).not.toHaveBeenCalled();

    el.querySelector<HTMLButtonElement>('.js-tv-sound')!.click();
    await settle();
    expect(sound.setMuted).toHaveBeenCalledWith(false);
    tv.state.set(room({ calledNumbers: [3, 4, 5] }));
    await settle();
    expect(sound.numberCalled).toHaveBeenCalledTimes(1);
    tv.state.set(room({ status: 'finished', calledNumbers: [3, 4, 5], winnerUserIds: ['ben'] }));
    await settle();
    expect(sound.win).toHaveBeenCalledTimes(1);
  });

  it('gives the screen back and restores the theme when it leaves', () => {
    fixture.destroy();
    expect(hold).toHaveBeenCalledWith(false);
  });
});
