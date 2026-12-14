import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Event as RouterEvent, NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { AuthService } from './auth.service';
import { GameEffectsService, roomCodeFromUrl } from './game-effects.service';
import { HapticsService } from './haptics.service';
import { PublicPartyState, PublicPlayer } from './models';
import { SocketService } from './socket.service';
import { SoundService } from './sound.service';
import { WakeLockService } from './wake-lock.service';

function player(userId: string, over: Partial<PublicPlayer> = {}): PublicPlayer {
  return { userId, displayName: userId, role: 'player', ready: false, connected: true, away: false, linesCompleted: 0, quit: false, ...over };
}

function party(over: Partial<PublicPartyState> = {}): PublicPartyState {
  return {
    roomCode: 'ABCD',
    adminUserId: 'me',
    status: 'setup',
    maxPlayers: 8,
    players: [player('me'), player('bob')],
    currentTurnUserId: null,
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    yourLayout: [],
    ...over,
  };
}

describe('GameEffectsService', () => {
  let state: WritableSignal<PublicPartyState | null>;
  let routerEvents: Subject<RouterEvent>;
  let haptics: jasmine.SpyObj<HapticsService>;
  let sound: jasmine.SpyObj<SoundService>;
  let wakeLock: jasmine.SpyObj<WakeLockService>;

  function setup(url = '/room/abcd'): void {
    state = signal<PublicPartyState | null>(null);
    routerEvents = new Subject();
    haptics = jasmine.createSpyObj<HapticsService>('HapticsService', ['yourTurn', 'win']);
    sound = jasmine.createSpyObj<SoundService>('SoundService', ['playerJoined']);
    wakeLock = jasmine.createSpyObj<WakeLockService>('WakeLockService', ['hold']);
    TestBed.configureTestingModule({
      providers: [
        { provide: SocketService, useValue: { state } },
        { provide: AuthService, useValue: { current: signal({ token: 't', user: { userId: 'me' } }) } },
        { provide: Router, useValue: { events: routerEvents, url } },
        { provide: HapticsService, useValue: haptics },
        { provide: SoundService, useValue: sound },
        { provide: WakeLockService, useValue: wakeLock },
      ],
    });
    TestBed.inject(GameEffectsService);
    TestBed.tick();
  }

  function show(over: Partial<PublicPartyState>): void {
    state.set(party(over));
    TestBed.tick();
  }

  function navigate(url: string): void {
    routerEvents.next(new NavigationEnd(1, url, url));
    TestBed.tick();
  }

  const holding = () => wakeLock.hold.calls.mostRecent().args[0];

  it('keeps the screen on only while the game is in progress', () => {
    setup();
    show({ status: 'setup' });
    expect(holding()).toBeFalse();
    show({ status: 'in_progress', currentTurnUserId: 'bob' });
    expect(holding()).toBeTrue();
    show({ status: 'finished', winnerUserIds: ['bob'] });
    expect(holding()).toBeFalse();
  });

  it('lets the screen sleep when you leave the game screen or quit', () => {
    setup();
    show({ status: 'in_progress', currentTurnUserId: 'bob' });
    navigate('/');
    expect(holding()).toBeFalse();

    navigate('/room/ABCD');
    expect(holding()).toBeTrue();
    show({ status: 'in_progress', currentTurnUserId: 'bob', players: [player('me', { quit: true }), player('bob')] });
    expect(holding()).toBeFalse();
  });

  it('ignores a room that is not the one on screen', () => {
    setup('/room/ZZZZ');
    show({ status: 'in_progress', currentTurnUserId: 'me' });
    expect(holding()).toBeFalse();
  });

  it('vibrates when your turn comes up, once per turn', () => {
    setup();
    show({ status: 'in_progress', currentTurnUserId: 'bob' });
    expect(haptics.yourTurn).not.toHaveBeenCalled();

    show({ status: 'in_progress', currentTurnUserId: 'me', calledNumbers: [7] });
    expect(haptics.yourTurn).toHaveBeenCalledTimes(1);
    show({ status: 'in_progress', currentTurnUserId: 'me', calledNumbers: [7], turnEndsAt: 5 });
    expect(haptics.yourTurn).toHaveBeenCalledTimes(1);
  });

  it('does not buzz on the first look at a game (page reload)', () => {
    setup();
    show({ status: 'in_progress', currentTurnUserId: 'me' });
    expect(haptics.yourTurn).not.toHaveBeenCalled();
  });

  it('vibrates for your win, not for someone else’s', () => {
    setup();
    show({ status: 'in_progress', currentTurnUserId: 'bob' });
    show({ status: 'finished', winnerUserIds: ['bob'] });
    expect(haptics.win).not.toHaveBeenCalled();

    show({ status: 'setup' });
    show({ status: 'in_progress', currentTurnUserId: 'bob' });
    show({ status: 'finished', winnerUserIds: ['bob', 'me'] });
    expect(haptics.win).toHaveBeenCalledTimes(1);
  });

  it('chimes when someone joins the room you are setting up', () => {
    setup();
    show({ status: 'setup', players: [player('me')] });
    expect(sound.playerJoined).not.toHaveBeenCalled();
    show({ status: 'setup', players: [player('me'), player('bob')] });
    expect(sound.playerJoined).toHaveBeenCalledTimes(1);
    show({ status: 'setup', players: [player('me'), player('bob', { ready: true })] });
    expect(sound.playerJoined).toHaveBeenCalledTimes(1);
  });

  it('reads the room code from the route', () => {
    expect(roomCodeFromUrl('/room/7k4p?x=1')).toBe('7K4P');
    expect(roomCodeFromUrl('/room/AB12/')).toBe('AB12');
    expect(roomCodeFromUrl('/')).toBeNull();
    expect(roomCodeFromUrl('/rooms')).toBeNull();
    expect(roomCodeFromUrl('/offline/room/7k4p')).toBe('7K4P');
    expect(roomCodeFromUrl('/offline')).toBeNull();
    expect(roomCodeFromUrl('/offline/join/room/7k4p')).toBe('7K4P');
    expect(roomCodeFromUrl('/offline/join')).toBeNull();
    expect(roomCodeFromUrl('/offline/host')).toBeNull();
  });

  describe('an offline game in this tab', () => {
    let local: WritableSignal<PublicPartyState | null>;

    function attach(): void {
      local = signal<PublicPartyState | null>(null);
      TestBed.inject(GameEffectsService).localGame.set({ state: local, meId: 'local-me' });
      TestBed.tick();
    }

    function offlineParty(over: Partial<PublicPartyState>): PublicPartyState {
      return party({ adminUserId: 'local-me', players: [player('local-me'), player('bot-1')], ...over });
    }

    it('keeps the screen on and buzzes your turn from the local game on its screen', () => {
      setup('/offline/room/abcd');
      attach();
      local.set(offlineParty({ status: 'in_progress', currentTurnUserId: 'bot-1' }));
      TestBed.tick();
      expect(holding()).toBeTrue();
      local.set(offlineParty({ status: 'in_progress', currentTurnUserId: 'local-me' }));
      TestBed.tick();
      expect(haptics.yourTurn).toHaveBeenCalledTimes(1);
    });

    it('ignores the socket room while an offline room is on screen', () => {
      setup('/offline/room/abcd');
      show({ status: 'in_progress' });
      expect(holding()).toBeFalse();
    });

    it('ignores the local game on the server room screen', () => {
      setup('/room/abcd');
      attach();
      local.set(offlineParty({ status: 'in_progress' }));
      TestBed.tick();
      expect(holding()).toBeFalse();
    });
  });
});
