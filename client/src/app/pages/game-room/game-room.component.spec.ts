import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { GameRoomComponent } from './game-room.component';
import { AuthService } from '../../core/auth.service';
import { BadgesEarned, GameEnded, SocketService } from '../../core/socket.service';
import { SoundService } from '../../core/sound.service';
import { VoiceService } from '../../core/voice.service';
import { ConfettiService } from '../../core/confetti.service';
import { CallRecord, PublicPartyState, PublicPlayer, PublicSeries } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import { HowToPlayComponent } from '../../components/how-to-play/how-to-play.component';
import { GHOST_CLICK_MS, OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { ToastService } from '../../ui/toast.service';
import { DialogRef } from '@angular/cdk/dialog';
import { of } from 'rxjs';
import { TvHostService } from '../../components/tv-pair/tv-host.service';
import { BotLevelDialogComponent } from '../../components/bot-level/bot-level-dialog.component';
import { HostPickerDialogComponent, HostPickerData } from '../../components/player-list/player-list.component';

const p = (over: Partial<PublicPlayer>): PublicPlayer => ({
  userId: 'x',
  displayName: 'X',
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
  ...over,
});

const LAYOUT = Array.from({ length: 25 }, (_, i) => i + 1);

function calls(numbers: number[], by = 'me', auto = false): CallRecord[] {
  return numbers.map((number, i) => ({ number, byUserId: by, auto, at: 1000 + i }));
}

function state(over: Partial<PublicPartyState> = {}): PublicPartyState {
  return {
    roomCode: '7K4P',
    adminUserId: 'maya',
    status: 'setup',
    maxPlayers: 6,
    players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben' })],
    currentTurnUserId: null,
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    yourLayout: LAYOUT,
    ...over,
  };
}

/** In a game, with `me` to call and a live turn timer. */
function playing(over: Partial<PublicPartyState> = {}): PublicPartyState {
  return state({ status: 'in_progress', currentTurnUserId: 'me', turnEndsAt: Date.now() + 20_000, ...over });
}

/** Stands in for the socket.io connection `SocketService.raw()` hands out. */
class FakeLive {
  connected = true;
  readonly acks: ((err: unknown, ack?: unknown) => void)[] = [];
  readonly emit = jasmine.createSpy('emit').and.callFake((_event: string, _payload: unknown, ack: (err: unknown, res?: unknown) => void) => {
    this.acks.push(ack);
    return this;
  });
  timeout(): this {
    return this;
  }
  on(): this {
    return this;
  }
  off(): this {
    return this;
  }
}

class FakeSocket {
  live: FakeLive | null = null;
  readonly state = signal<PublicPartyState | null>(null);
  readonly connected = signal(true);
  readonly reconnecting = signal(false);
  readonly clockOffset = signal<number | null>(null);
  readonly gameEnded = signal<GameEnded | null>(null);
  readonly notice = signal<{ roomCode: string; message: string } | null>(null);
  readonly acknowledgeNotice = jasmine.createSpy('acknowledgeNotice').and.callFake(() => this.notice.set(null));
  readonly badgesEarned = signal<BadgesEarned | null>(null);
  readonly acknowledgeBadges = jasmine.createSpy('acknowledgeBadges').and.callFake(() => this.badgesEarned.set(null));
  readonly connect = jasmine.createSpy('connect');
  readonly enterRoom = jasmine.createSpy('enterRoom');
  readonly joinParty = jasmine.createSpy('joinParty').and.resolveTo({ ok: true });
  readonly acknowledgeGameEnded = jasmine.createSpy('acknowledgeGameEnded').and.callFake(() => this.gameEnded.set(null));
  readonly callNumber = jasmine.createSpy('callNumber').and.resolveTo({ ok: true });
  readonly endGame = jasmine.createSpy('endGame').and.resolveTo({ ok: true });
  readonly kickPlayer = jasmine.createSpy('kickPlayer').and.resolveTo({ ok: true });
  readonly addBot = jasmine.createSpy('addBot').and.resolveTo({ ok: true, botUserId: 'bot-1' });
  readonly startGame = jasmine.createSpy('startGame').and.resolveTo({ ok: true });
  readonly holdAutoStart = jasmine.createSpy('holdAutoStart').and.resolveTo({ ok: true });
  readonly setNotReady = jasmine.createSpy('setNotReady').and.resolveTo({ ok: true });
  readonly setBoard = jasmine.createSpy('setBoard').and.resolveTo({ ok: true });
  readonly setReady = jasmine.createSpy('setReady').and.resolveTo({ ok: true });
  readonly restartGame = jasmine.createSpy('restartGame').and.resolveTo({ ok: true });
  readonly quitGame = jasmine.createSpy('quitGame').and.resolveTo({ ok: true });
  readonly leaveParty = jasmine.createSpy('leaveParty').and.resolveTo({ ok: true });
  readonly emitWithAck = jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true });
  readonly leaveRoomLocally = jasmine.createSpy('leaveRoomLocally');
  raw(): FakeLive | null {
    return this.live;
  }
}

describe('GameRoomComponent', () => {
  let socket: FakeSocket;
  let dialogs: jasmine.SpyObj<AppDialog>;
  let toasts: jasmine.SpyObj<ToastService>;
  let voice: jasmine.SpyObj<VoiceService>;
  let fixture: ComponentFixture<GameRoomComponent>;
  let el: HTMLElement;

  beforeEach(async () => {
    socket = new FakeSocket();
    dialogs = jasmine.createSpyObj<AppDialog>('AppDialog', ['open', 'confirm', 'closeAll']);
    dialogs.confirm.and.resolveTo(true);
    toasts = jasmine.createSpyObj<ToastService>('ToastService', ['show', 'info', 'success', 'warn', 'error', 'dismiss', 'clear']);
    voice = jasmine.createSpyObj<VoiceService>('VoiceService', ['sayNumber', 'stop']);
    await TestBed.configureTestingModule({
      imports: [GameRoomComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ code: '7k4p' }) } } },
        { provide: SocketService, useValue: socket },
        { provide: AppDialog, useValue: dialogs },
        { provide: ToastService, useValue: toasts },
        {
          provide: SoundService,
          useValue: { muted: signal(false), toggleMute() {}, yourTurn() {}, numberCalled() {}, lineCompleted() {}, win() {}, lose() {} },
        },
        { provide: VoiceService, useValue: voice },
        { provide: ConfettiService, useValue: { canBurst: () => false, celebrate: () => () => undefined } },
        { provide: TvHostService, useValue: { pendingCode: signal(null), screens: () => 0, refresh: async () => undefined } },
      ],
    }).compileComponents();
    TestBed.inject(AuthService).current.set({
      token: 't',
      user: { userId: 'me', username: 'ben', displayName: 'Ben', role: 'player' },
    });
  });

  function render(s: PublicPartyState | null): void {
    socket.state.set(s);
    fixture = TestBed.createComponent(GameRoomComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
  }

  function update(s: PublicPartyState): void {
    socket.state.set(s);
    fixture.detectChanges();
  }

  /** The room's turn clock keeps the zone busy, so whenStable() never settles: flush a macrotask instead. */
  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  describe('6x6 board', () => {
    const SIX = Array.from({ length: 36 }, (_, i) => i + 1);
    const settings = { turnSeconds: 30 as const, botSpeed: 'normal' as const, boardSize: 6 as const };

    it('deals a 36-number board to arrange', () => {
      render(state({ settings, yourLayout: Array(36).fill(null), players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben', ready: false })] }));
      expect(el.querySelectorAll('.board--setup .cell').length).toBe(36);
      expect(el.querySelector('.board--setup')!.classList).toContain('board--6');
    });

    it('shows the ready board as a 6-wide mini board', () => {
      render(state({ settings, yourLayout: SIX }));
      expect(el.querySelector('.mini')!.classList).toContain('mini--6');
      expect(el.querySelectorAll('.mini i').length).toBe(36);
    });

    it('plays on six rows of six, with B-I-N-G-O-! and lines out of six', () => {
      render(playing({ settings, yourLayout: SIX, calledNumbers: [1, 2, 3, 4, 5, 6], calls: calls([1, 2, 3, 4, 5, 6]) }));
      const board = el.querySelector('.board[role="grid"]')!;
      expect(board.classList).toContain('board--6');
      expect(board.querySelectorAll('[role="row"]').length).toBe(6);
      expect(board.querySelectorAll('.cell').length).toBe(36);
      expect(board.querySelector('.strikes')!.getAttribute('viewBox')).toBe('0 0 6 6');
      expect(board.querySelectorAll('.strikes line').length).toBe(1);
      expect([...el.querySelectorAll('.board-head .letter')].map((l) => l.textContent).join('')).toBe('BINGO!');
      expect(text('.board-head__lines')).toBe('0 of 6 lines');
    });
  });

  describe('Blind mode', () => {
    const settings = { turnSeconds: 30 as const, botSpeed: 'normal' as const, blind: true as const };

    it('badges the header in setup and in the game, and only in a Blind room', () => {
      render(state({ settings }));
      expect(el.querySelector('.js-blind-badge')!.textContent!.trim()).toBe('Blind');
      expect(el.querySelector('.js-blind-badge')!.getAttribute('aria-label')).toContain("Nobody sees anyone else's lines");
      update(playing({ settings, players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin', linesCompleted: null }), p({ userId: 'me', displayName: 'Ben', linesCompleted: 1 })] }));
      expect(el.querySelector('.js-blind-badge')).not.toBeNull();
      update(playing());
      expect(el.querySelector('.js-blind-badge')).toBeNull();
    });

    it('shows a hidden rival as "?" and my own count as usual', () => {
      render(playing({ settings, players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin', linesCompleted: null }), p({ userId: 'me', displayName: 'Ben', linesCompleted: 0 })] }));
      expect(el.querySelectorAll('.js-lines-hidden').length).toBeGreaterThan(0);
      expect(text('.board-head__lines')).toBe('0 of 5 lines');
    });

    it('offers the Blind row in settings, but not in a daily', () => {
      render(state({ settings }));
      expect(el.querySelectorAll('.js-blind, .js-blind-ro').length).toBeGreaterThan(0);
      render(state({ settings: { turnSeconds: 30, botSpeed: 'normal' }, daily: { day: '2026-12-15', number: 1, ranked: true } }));
      expect(el.querySelectorAll('.js-blind, .js-blind-ro').length).toBe(0);
    });
  });

  describe('setup', () => {
    it('joins the room when it has no state for it yet', () => {
      render(null);
      expect(socket.enterRoom).toHaveBeenCalledWith('7K4P');
      expect(socket.joinParty).toHaveBeenCalledWith('7K4P');
      expect(text('main')).toContain('Joining room 7K4P');
    });

    it('shows the board setup until I am ready', () => {
      render(state({ players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben', ready: false })] }));
      expect(socket.joinParty).not.toHaveBeenCalled();
      expect(el.querySelector('app-board-setup')).not.toBeNull();
      expect(text('.setup__side .chip')).toBe('1 of 2');
    });

    it('as a ready guest, waits for the other boards; the game starts by itself', () => {
      render(state({ players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'c', displayName: 'Cara', ready: false })] }));
      expect(text('.room__head h1')).toBe('Waiting for boards');
      expect(text('.room__head p')).toBe("2 of 3 players ready. You're ready.");
      expect(text('.room__acts .notice')).toBe('The game starts by itself once everyone is ready.');
      expect(el.querySelector('.js-start')).toBeNull();
      expect(el.querySelector('app-auto-start')).toBeNull();
    });

    it('as a ready guest, waits for the host by name once the host pressed Wait', () => {
      render(state({ autoStartHeld: true, players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben' })] }));
      expect(text('.room__head h1')).toBe('Waiting for Maya to start');
      expect(text('.room__acts .notice')).toBe('Maya will start the game.');
    });

    it('shows the countdown instead of Start while it runs; the guest gets no buttons', () => {
      render(state({ autoStartAt: Date.now() + 5_000, players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben' })] }));
      expect(text('.room__head h1')).toBe("Everyone's ready");
      expect(text('.room__head p')).toBe('The game starts in a few seconds.');
      expect(el.querySelector('.room__acts app-auto-start')).not.toBeNull();
      expect(el.querySelector('.room__acts .notice')).toBeNull();
      expect(el.querySelector('.js-start-now')).toBeNull();
      expect(el.querySelector('.js-wait')).toBeNull();
    });

    it('as host, Start now during the countdown runs the normal start', async () => {
      render(state({ adminUserId: 'me', autoStartAt: Date.now() + 5_000 }));
      expect(el.querySelector('.js-start')).toBeNull();
      el.querySelector<HTMLButtonElement>('.js-start-now')!.click();
      await settle();
      expect(socket.startGame).toHaveBeenCalledOnceWith('7K4P');
    });

    it('as host, Wait holds the countdown and brings back the Start button', async () => {
      render(state({ adminUserId: 'me', autoStartAt: Date.now() + 5_000 }));
      el.querySelector<HTMLButtonElement>('.js-wait')!.click();
      await settle();
      expect(socket.holdAutoStart).toHaveBeenCalledOnceWith('7K4P');
      update(state({ adminUserId: 'me', autoStartAt: null, autoStartHeld: true }));
      expect(el.querySelector('app-auto-start')).toBeNull();
      expect(text('.js-start')).toBe('Start game');
    });

    it('as host, keeps Start disabled with the reason', () => {
      render(
        state({
          adminUserId: 'me',
          players: [p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'l', displayName: 'Lena', ready: false }), p({ userId: 'pr', displayName: 'Priya', ready: false })],
        }),
      );
      const start = el.querySelector<HTMLButtonElement>('.js-start')!;
      expect(text('.room__head h1')).toBe('Waiting for boards');
      expect(start.disabled).toBeTrue();
      expect(start.textContent?.trim()).toBe('Waiting on Lena and Priya');
    });

    it('needs a second player before anything else', () => {
      render(state({ adminUserId: 'me', players: [p({ userId: 'me', displayName: 'Ben' })] }));
      expect(text('.room__head h1')).toBe('Invite your friends');
      expect(text('.js-start')).toBe('Need 1 more player');
      expect(el.querySelector('app-progress')).toBeNull();
    });

    it("says everyone's in when the room is full and ready, and starts", async () => {
      render(state({ adminUserId: 'me', maxPlayers: 2 }));
      expect(text('.room__head h1')).toBe("Everyone's in");
      expect(text('.room__head p')).toBe('2 of 2 seats filled, all ready.');
      el.querySelector<HTMLButtonElement>('.js-start')!.click();
      await settle();
      expect(socket.startGame).toHaveBeenCalledWith('7K4P');
    });

    it('stops a running countdown before asking, so the game never starts under the sheet', async () => {
      dialogs.confirm.and.resolveTo(false);
      render(state({ autoStartAt: Date.now() + 5_000 }));
      el.querySelector<HTMLButtonElement>('.js-rearrange')!.click();
      await settle();
      expect(socket.setNotReady).toHaveBeenCalledOnceWith('7K4P');
      expect(socket.setNotReady).toHaveBeenCalledBefore(dialogs.confirm);
      // "Stay ready": ready again, a fresh countdown.
      expect(socket.setReady).toHaveBeenCalledOnceWith('7K4P');
    });

    it('going back after a stopped countdown does not un-ready twice', async () => {
      dialogs.confirm.and.resolveTo(true);
      render(state({ autoStartAt: Date.now() + 5_000 }));
      el.querySelector<HTMLButtonElement>('.js-rearrange')!.click();
      await settle();
      expect(socket.setNotReady).toHaveBeenCalledTimes(1);
      expect(socket.setReady).not.toHaveBeenCalled();
    });

    it('confirms before going back to rearrange', async () => {
      render(state());
      el.querySelector<HTMLButtonElement>('.js-rearrange')!.click();
      await settle();
      expect(dialogs.confirm.calls.mostRecent().args[0].title).toBe('Go back and rearrange?');
      expect(socket.setNotReady).toHaveBeenCalledWith('7K4P');
    });

    it('uses the party wording when the host removes someone before the game', async () => {
      render(state({ adminUserId: 'me', players: [p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'l', displayName: 'Lena' })] }));
      await fixture.componentInstance.confirmKick('l');
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('Remove Lena?');
      expect(opts.body).toBe('Lena goes back to the lobby and leaves this party.');
      expect(socket.kickPlayer).toHaveBeenCalledWith('7K4P', 'l');
    });
  });

  describe('host controls', () => {
    const lena = p({ userId: 'l', displayName: 'Lena' });
    const room = (over: Partial<PublicPartyState> = {}) =>
      state({ adminUserId: 'me', players: [p({ userId: 'me', displayName: 'Ben' }), lena], ...over });

    it('makes another player host after a confirm that says I stay', async () => {
      render(room());
      await fixture.componentInstance.confirmMakeHost('l');
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('Make Lena the host?');
      expect(opts.body).toBe("You'll stay in the room as a player.");
      expect(opts.destructive).toBeFalsy();
      expect(socket.emitWithAck).toHaveBeenCalledWith('party:transferHost', { roomCode: '7K4P', userId: 'l' });
    });

    it('works mid-game and on the results screen too', async () => {
      render(room({ status: 'in_progress', currentTurnUserId: 'l', turnEndsAt: Date.now() + 20_000 }));
      await fixture.componentInstance.confirmMakeHost('l');
      update(room({ status: 'finished', winnerUserIds: ['l'] }));
      await fixture.componentInstance.confirmMakeHost('l');
      expect(socket.emitWithAck).toHaveBeenCalledTimes(2);
    });

    it('does nothing when the host thinks again', async () => {
      dialogs.confirm.and.resolveTo(false);
      render(room());
      await fixture.componentInstance.confirmMakeHost('l');
      expect(socket.emitWithAck).not.toHaveBeenCalled();
    });

    it('shows a refused hand-over as an error', async () => {
      socket.emitWithAck.and.resolveTo({ ok: false, error: 'That player is away right now.' });
      render(room());
      await fixture.componentInstance.confirmMakeHost('l');
      expect(toasts.error).toHaveBeenCalledWith('That player is away right now.');
    });

    it('refuses guests, bots, players who quit and away players without asking', async () => {
      render(
        room({
          players: [
            p({ userId: 'me', displayName: 'Ben' }),
            p({ userId: 'g', displayName: 'Sam', guest: true }),
            p({ userId: 'bot-1', displayName: 'Robo', bot: { level: 'easy' } }),
            p({ userId: 'q', displayName: 'Quinn', quit: true }),
            p({ userId: 'a', displayName: 'Ana', connected: false, away: true }),
          ],
        }),
      );
      for (const id of ['g', 'bot-1', 'q', 'a']) await fixture.componentInstance.confirmMakeHost(id);
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(socket.emitWithAck).not.toHaveBeenCalled();
      expect(toasts.error.calls.allArgs().map((a) => a[0])).toEqual([
        "Sam can't be the host: guests can't host.",
        "Robo can't be the host: bots can't host.",
        "Quinn can't be the host: left the game.",
        "Ana can't be the host: away right now.",
      ]);
    });

    it('is host-only', async () => {
      render(state());
      await fixture.componentInstance.confirmMakeHost('maya');
      expect(dialogs.confirm).not.toHaveBeenCalled();
    });

    it('puts a Make host button on players who can take over, in the setup list', () => {
      render(room({ players: [p({ userId: 'me', displayName: 'Ben' }), lena, p({ userId: 'g', displayName: 'Sam', guest: true })] }));
      const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('.js-make-host'));
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Make Lena the host']);
    });

    it('opens the host picker from the room menu', () => {
      render(room());
      fixture.componentInstance.openHostPicker();
      expect(dialogs.open).toHaveBeenCalledWith(HostPickerDialogComponent, jasmine.anything());
      const data = dialogs.open.calls.mostRecent().args[1]!.data as HostPickerData;
      expect(data.meId).toBe('me');
      dialogs.confirm.and.resolveTo(false);
      data.pick('l');
      expect(dialogs.closeAll).toHaveBeenCalled();
    });

    it('closes the party after a destructive confirm, then goes to the lobby', async () => {
      render(room({ status: 'in_progress', currentTurnUserId: 'l', turnEndsAt: Date.now() + 20_000 }));
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      await fixture.componentInstance.confirmCloseParty();
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('Close the party for everyone?');
      expect(opts.body).toBe('This ends the game and the room.');
      expect(opts.destructive).toBeTrue();
      expect(socket.emitWithAck).toHaveBeenCalledWith('party:close', { roomCode: '7K4P' });
      expect(socket.leaveRoomLocally).toHaveBeenCalledWith('7K4P');
      expect(toasts.info).toHaveBeenCalledWith('You closed the party', jasmine.objectContaining({ detail: 'Room 7K4P is gone for everyone.' }));
      expect(navigate).toHaveBeenCalledWith(['/lobby']);
    });

    it('keeps the room when the close is refused or cancelled', async () => {
      render(room());
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      socket.emitWithAck.and.resolveTo({ ok: false, error: 'Only the host can close the party.' });
      await fixture.componentInstance.confirmCloseParty();
      expect(toasts.error).toHaveBeenCalledWith('Only the host can close the party.');
      dialogs.confirm.and.resolveTo(false);
      await fixture.componentInstance.confirmCloseParty();
      expect(socket.emitWithAck).toHaveBeenCalledTimes(1);
      expect(socket.leaveRoomLocally).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('tells the new host what they can do, in place of the room notice', () => {
      toasts.info.and.returnValue(7);
      render(state());
      socket.notice.set({ roomCode: '7K4P', message: 'Maya made Ben the host.' });
      fixture.detectChanges();
      update(state({ adminUserId: 'me' }));
      expect(toasts.dismiss).toHaveBeenCalledWith(7);
      expect(toasts.info).toHaveBeenCalledWith("You're the host now", {
        icon: 'crown',
        detail: 'Maya made you the host. You start the game when everyone is ready.',
      });
    });

    it('leaves a hand-over between others to the room notice', () => {
      render(state({ players: [...state().players, lena] }));
      update(state({ adminUserId: 'l', players: [...state().players, lena] }));
      expect(toasts.info).not.toHaveBeenCalled();
    });
  });

  describe('practice bots', () => {
    const hostState = (over: Partial<PublicPartyState> = {}) =>
      state({ adminUserId: 'me', players: [p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'l', displayName: 'Lena' })], ...over });

    async function waitFor(check: () => boolean): Promise<void> {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(check()).toBeTrue();
    }

    it('lets the host add a bot at the level picked', async () => {
      render(hostState());
      dialogs.open.and.returnValue({ closed: of('normal') } as unknown as DialogRef<unknown, unknown>);
      el.querySelector<HTMLButtonElement>('.js-add-bot')!.click();
      await waitFor(() => socket.addBot.calls.count() > 0);
      expect(dialogs.open.calls.mostRecent().args[0]).toBe(BotLevelDialogComponent);
      expect(socket.addBot).toHaveBeenCalledOnceWith('7K4P', 'normal');
    });

    it('shows a refused bot as an error', async () => {
      render(hostState());
      dialogs.open.and.returnValue({ closed: of('easy') } as unknown as DialogRef<unknown, unknown>);
      socket.addBot.and.resolveTo({ ok: false, error: 'The room is full.' });
      el.querySelector<HTMLButtonElement>('.js-add-bot')!.click();
      await waitFor(() => toasts.error.calls.count() > 0);
      expect(toasts.error.calls.mostRecent().args[0]).toBe('The room is full.');
    });

    it('offers Add bot only to the host, with a free seat, in setup', () => {
      render(hostState({ maxPlayers: 2 }));
      expect(el.querySelector('.js-add-bot')).toBeNull();
      update(hostState({ adminUserId: 'l' }));
      expect(el.querySelector('.js-add-bot')).toBeNull();
      update(hostState());
      expect(el.querySelector('.js-add-bot')).not.toBeNull();
    });

    it('offers Invite everyone online only to the host, in setup, in a game without bots, with a free seat', () => {
      render(hostState());
      expect(el.querySelector('.js-invite-online')?.textContent?.trim()).toBe('Invite everyone online');
      update(hostState({ adminUserId: 'l' }));
      expect(el.querySelector('.js-invite-online')).toBeNull();
      update(hostState({ maxPlayers: 2 }));
      expect(el.querySelector('.js-invite-online')).toBeNull();
      update(hostState({ practice: true }));
      expect(el.querySelector('.js-invite-online')).toBeNull();
      update(hostState({ players: [p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'easy' } })] }));
      expect(el.querySelector('.js-invite-online')).toBeNull();
      update(playing({ adminUserId: 'me' }));
      expect(el.querySelector('.js-invite-online')).toBeNull();
    });

    it('removes a bot in setup without asking', async () => {
      render(hostState({ players: [p({ userId: 'me', displayName: 'Ben' }), p({ userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'easy' } })] }));
      await fixture.componentInstance.confirmKick('bot-1');
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(socket.kickPlayer).toHaveBeenCalledWith('7K4P', 'bot-1');
    });
  });

  describe('in game', () => {
    it('lets me call an open number and shows it pending while in flight', async () => {
      let resolve!: (v: { ok: boolean }) => void;
      socket.callNumber.and.returnValue(new Promise((r) => (resolve = r)));
      render(playing({ calledNumbers: [3], calls: calls([3], 'maya') }));
      const cells = Array.from(el.querySelectorAll<HTMLButtonElement>('.cell'));
      expect(cells.length).toBe(25);
      expect(el.querySelectorAll('.cell.is-open').length).toBe(24);
      expect(cells[2].classList).toContain('is-hit');
      expect(cells[2].getAttribute('aria-label')).toBe('3, called');

      cells[8].click();
      fixture.detectChanges();
      expect(socket.callNumber).toHaveBeenCalledWith('7K4P', 9);
      expect(cells[8].classList).toContain('is-pending');
      expect(cells[8].getAttribute('aria-label')).toBe('Calling 9');
      expect(el.querySelectorAll('.cell.is-open').length).toBe(0);

      resolve({ ok: true });
      await settle();
      fixture.detectChanges();
      expect(el.querySelector('.cell.is-pending')).toBeNull();
    });

    it('ignores a ghost tap on the board right after an overlay closes', () => {
      let now = Date.now();
      spyOn(Date, 'now').and.callFake(() => now);
      render(playing({ calledNumbers: [3], calls: calls([3], 'maya') }));
      const tap = () => el.querySelectorAll<HTMLButtonElement>('.cell')[8].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));

      TestBed.inject(OverlayCloseGuard).markClosed();
      now += 300;
      tap();
      expect(socket.callNumber).not.toHaveBeenCalled();

      now += GHOST_CLICK_MS - 300;
      tap();
      expect(socket.callNumber).toHaveBeenCalledOnceWith('7K4P', 9);
    });

    it("leaves numbers closed when it isn't my turn", () => {
      render(playing({ currentTurnUserId: 'maya' }));
      expect(el.querySelectorAll('.cell.is-open').length).toBe(0);
      expect(el.querySelector('.cell')!.getAttribute('aria-label')).toBe('1, not called');
    });

    it('freezes the board while paused or offline', () => {
      render(playing({ turnEndsAt: null }));
      expect(el.querySelector('.board-wrap')!.classList).toContain('is-frozen');
      expect(el.querySelectorAll('.cell.is-open').length).toBe(0);

      update(playing());
      expect(el.querySelector('.board-wrap')!.classList).not.toContain('is-frozen');
      socket.connected.set(false);
      fixture.detectChanges();
      expect(el.querySelector('.board-wrap')!.classList).toContain('is-frozen');
      expect(el.querySelector('.board')!.getAttribute('aria-label')).toContain('Reconnecting');
    });

    it('strikes completed lines and lights their letters', () => {
      render(
        playing({
          calledNumbers: [1, 2, 3, 4, 5],
          calls: calls([1, 2, 3, 4, 5]),
          players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', linesCompleted: 1 })],
        }),
      );
      expect(el.querySelectorAll('.strikes line').length).toBe(1);
      expect(el.querySelectorAll('.letter.is-on').length).toBe(1);
      expect(el.querySelector('.letters')!.getAttribute('aria-label')).toBe('1 of 5 lines: B');
      expect(el.querySelector('.cell.is-latest')!.textContent?.trim()).toBe('5');
    });

    it('lets the host end the game after a destructive confirm', async () => {
      render(playing({ adminUserId: 'me' }));
      el.querySelector<HTMLButtonElement>('.js-end')!.click();
      await settle();
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('End the game for everyone?');
      expect(opts.destructive).toBeTrue();
      expect(socket.endGame).toHaveBeenCalledWith('7K4P');
    });

    it('does not end the game when the host keeps playing', async () => {
      dialogs.confirm.and.resolveTo(false);
      render(playing({ adminUserId: 'me' }));
      await fixture.componentInstance.confirmEndGame();
      expect(socket.endGame).not.toHaveBeenCalled();
    });

    it('hides host tools from guests', () => {
      render(playing());
      expect(el.querySelector('.js-end')).toBeNull();
    });

    it('confirms a mid-game kick as a loss for that player', async () => {
      render(playing({ adminUserId: 'me', currentTurnUserId: 'maya' }));
      await fixture.componentInstance.confirmKick('maya');
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('Remove Maya from this game?');
      expect(opts.body).toBe('Maya counts as having lost this game. Everyone else keeps playing.');
      expect(socket.kickPlayer).toHaveBeenCalledWith('7K4P', 'maya');
    });

    it('shows the watching notice after I quit', () => {
      render(playing({ players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', quit: true })] }));
      expect(text('.game__quit')).toContain("You quit this game, so you're watching.");
      expect(el.querySelectorAll('.cell.is-open').length).toBe(0);
    });
  });

  describe('spoken calls', () => {
    it('says each new call, and only the newest of a burst', () => {
      render(playing({ currentTurnUserId: 'maya', calledNumbers: [3], calls: calls([3], 'maya') }));
      expect(voice.sayNumber).withContext('nothing new on load').not.toHaveBeenCalled();
      update(playing({ calledNumbers: [3, 17], calls: calls([3, 17], 'maya') }));
      expect(voice.sayNumber).toHaveBeenCalledOnceWith(17);
      update(playing({ calledNumbers: [3, 17, 8, 21, 5], calls: calls([3, 17, 8, 21, 5], 'maya', true) }));
      expect(voice.sayNumber.calls.allArgs()).toEqual([[17], [5]]);
    });

    it('says the winning call too', () => {
      render(playing({ calledNumbers: [3], calls: calls([3]) }));
      update(state({ status: 'finished', calledNumbers: [3, 9], calls: calls([3, 9]), winnerUserIds: ['me'] }));
      expect(voice.sayNumber).toHaveBeenCalledOnceWith(9);
    });

    it('stays quiet for a player who quit, and stops speaking on leaving the room', () => {
      const quitMe = [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', quit: true })];
      render(playing({ currentTurnUserId: 'maya', players: quitMe }));
      update(playing({ currentTurnUserId: 'maya', players: quitMe, calledNumbers: [4], calls: calls([4], 'maya') }));
      expect(voice.sayNumber).not.toHaveBeenCalled();
      fixture.destroy();
      expect(voice.stop).toHaveBeenCalled();
    });
  });

  describe('announcements', () => {
    const awayMaya = p({ userId: 'maya', displayName: 'Maya', role: 'admin', connected: false, away: true });

    it('toasts a live auto-call for an away player', () => {
      render(playing({ currentTurnUserId: 'maya', players: [awayMaya, p({ userId: 'me', displayName: 'Ben' })] }));
      expect(toasts.warn).not.toHaveBeenCalled();
      update(
        playing({
          players: [awayMaya, p({ userId: 'me', displayName: 'Ben' })],
          calledNumbers: [16],
          calls: calls([16], 'maya', true),
        }),
      );
      expect(toasts.warn).toHaveBeenCalledOnceWith('Auto-called 16 for Maya', {
        icon: 'bolt',
        detail: 'Maya is away. Their turn was called for them.',
      });
    });

    it('stays quiet about manual calls', () => {
      render(playing({ currentTurnUserId: 'maya' }));
      update(playing({ calledNumbers: [16], calls: calls([16], 'maya') }));
      expect(toasts.warn).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
    });

    it('welcomes me back with the numbers called for me', () => {
      render(playing({ currentTurnUserId: 'maya' }));
      socket.connected.set(false);
      update(playing({ currentTurnUserId: 'maya' }));
      socket.connected.set(true);
      update(
        playing({
          currentTurnUserId: 'maya',
          calledNumbers: [14, 2, 5],
          calls: [...calls([14], 'me', true), ...calls([2], 'maya'), ...calls([5], 'me', true)],
        }),
      );
      expect(toasts.success).toHaveBeenCalledOnceWith('Welcome back', {
        icon: 'check',
        detail: 'While you were away we called 14 and 5 for you.',
      });
    });

    it('tells me when I become host', () => {
      render(playing({ currentTurnUserId: 'maya' }));
      update(playing({ adminUserId: 'me', currentTurnUserId: 'maya', players: [awayMaya, p({ userId: 'me', displayName: 'Ben' })] }));
      expect(toasts.info).toHaveBeenCalledOnceWith("You're the host now", {
        icon: 'crown',
        detail: 'Maya went away. You can end the game or remove players.',
      });
    });

    it('tells everyone when the host left with nobody to take over', () => {
      render(playing({ currentTurnUserId: 'maya' }));
      update(playing({ adminUserId: '', hostLeft: true, currentTurnUserId: 'maya' }));
      expect(toasts.info).toHaveBeenCalledOnceWith('Maya left the game', {
        icon: 'info',
        detail: 'Nobody else can host, so the game plays on to the end. There is no next round in this room.',
      });
    });

    it('does not tell the host who left about themselves', () => {
      render(playing({ adminUserId: 'me', currentTurnUserId: 'maya' }));
      update(playing({ adminUserId: '', hostLeft: true, currentTurnUserId: 'maya' }));
      expect(toasts.info).not.toHaveBeenCalled();
    });

    it('toasts a room notice for this room and acknowledges it', () => {
      render(state());
      socket.notice.set({ roomCode: '7K4P', message: 'You show as "Sam (guest)" in this room.' });
      fixture.detectChanges();
      expect(toasts.info).toHaveBeenCalledOnceWith('Room update', {
        icon: 'info',
        detail: 'You show as "Sam (guest)" in this room.',
      });
      expect(socket.acknowledgeNotice).toHaveBeenCalled();
    });

    it('toasts the one badge the game earned by name', () => {
      render(state());
      socket.badgesEarned.set({ roomCode: '7K4P', badges: [{ id: 'lethal', name: 'Lethal weapon', icon: '🗡️' }] });
      fixture.detectChanges();
      expect(toasts.success).toHaveBeenCalledOnceWith('🗡️ New badge: Lethal weapon', jasmine.objectContaining({ detail: 'Added to your profile.' }));
    });

    it('toasts the badges the game earned, for this room only, and acknowledges them', () => {
      render(state());
      socket.badgesEarned.set({ roomCode: 'ZZZZ', badges: [{ id: 'x', name: 'Other room', icon: '⭐' }] });
      fixture.detectChanges();
      expect(toasts.success).not.toHaveBeenCalled();
      socket.badgesEarned.set({
        roomCode: '7K4P',
        badges: [
          { id: 'first-bingo', name: 'First BINGO', icon: '🎉' },
          { id: 'speedster', name: 'Speedster', icon: '⚡' },
        ],
      });
      fixture.detectChanges();
      // One toast for the lot, so they never push each other off the screen.
      expect(toasts.success).toHaveBeenCalledOnceWith('2 new badges', jasmine.objectContaining({ detail: '🎉 First BINGO · ⚡ Speedster' }));
      expect(socket.acknowledgeBadges).toHaveBeenCalled();
      expect(socket.badgesEarned()).toBeNull();
    });

    it('shows a guest who ended the game, then acknowledges it', () => {
      render(state({ players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', ready: false })] }));
      socket.gameEnded.set({ roomCode: '7K4P', byUserId: 'maya' });
      fixture.detectChanges();
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe('Maya ended the game');
      expect(opts.cancelLabel).toBeNull();
      expect(opts.confirmLabel).toBe('Arrange my board');
      expect(socket.acknowledgeGameEnded).toHaveBeenCalled();
    });

    it('only toasts the host who ended it', () => {
      render(state({ adminUserId: 'me' }));
      socket.gameEnded.set({ roomCode: '7K4P', byUserId: 'me' });
      fixture.detectChanges();
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(toasts.info).toHaveBeenCalledWith('Game ended', jasmine.anything());
    });
  });

  it('shows the game over screen when finished', () => {
    render(state({ status: 'finished', winnerUserIds: ['me'], calls: calls([1, 2, 3]) }));
    expect(el.querySelector('app-game-over')).not.toBeNull();
    expect(text('#over-heading')).toBe('You win!');
  });

  it('shows the reaction button in the top bar in setup, in game and on results, and hides it once I quit', () => {
    const react = () => el.querySelectorAll('.topbar app-reactions .rx-open');
    render(state());
    expect(react().length).toBe(1);
    update(playing());
    expect(react().length).toBe(1);
    update(state({ status: 'finished', winnerUserIds: ['maya'] }));
    expect(react().length).toBe(1);
    update(playing({ players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'me', displayName: 'Ben', quit: true })] }));
    expect(react().length).toBe(0);
  });

  describe('in a series', () => {
    const row = (userId: string, displayName: string, points: number) => ({ userId, displayName, points, left: false, guest: false, bot: false });
    const bo5 = (games: number, championUserIds: string[] = []): PublicSeries => ({
      bestOf: 5,
      target: 3,
      games,
      scores: [row('me', 'Ben', championUserIds.length ? 3 : 1), row('maya', 'Maya', 1)],
      championUserIds,
    });
    const header = () => el.querySelector('header.topbar')!;

    it('keeps the score out of the room bar: room code, players, reactions and menu only', () => {
      render(playing({ series: bo5(2) }));
      expect(header().querySelector('app-series-chip, .js-series-chip, .series-chip')).toBeNull();
      expect(header().textContent).not.toContain('Bo5');
      expect(header().querySelector('.room-id b')!.textContent).toBe('7K4P');
      expect(header().querySelector('[aria-label="Players: 2 players"]')).not.toBeNull();
      expect(header().querySelector('app-reactions')).not.toBeNull();
      expect(header().querySelector('app-room-menu')).not.toBeNull();
    });

    it('keeps it out on the results too, mid-series and once won', () => {
      render(state({ status: 'finished', winnerUserIds: ['me'], calls: calls([1, 2]), series: bo5(2) }));
      expect(header().textContent).not.toContain('Bo5');
      expect(text('app-game-over .js-series-next')).toBe('Game 2 of 5 · next game starts soon');
      update(state({ status: 'finished', winnerUserIds: ['me'], calls: calls([1, 2]), series: bo5(3, ['me']) }));
      expect(header().textContent).not.toContain('Bo5');
      expect(text('app-game-over .js-series-win')).toBe('You win the series 3–1');
    });
  });

  describe('as a guest', () => {
    beforeEach(() => {
      TestBed.inject(AuthService).current.set({
        token: 't',
        user: { userId: 'guest-1', username: '', displayName: 'Visitor', role: 'player', guest: true, roomCode: '7K4P' },
      });
    });

    it('has no back-to-lobby button in setup', () => {
      render(state({ players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'guest-1', displayName: 'Visitor' })] }));
      expect(el.querySelector('[aria-label^="Back to lobby"]')).toBeNull();
      expect(el.querySelector('.topbar--back')).toBeNull();
    });

    it('leaves the finished room from the game over screen', async () => {
      render(state({ status: 'finished', winnerUserIds: ['maya'], calls: calls([1, 2, 3]), players: [p({ userId: 'maya', displayName: 'Maya' }), p({ userId: 'guest-1', displayName: 'Visitor' })] }));
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      const leave = el.querySelector<HTMLButtonElement>('app-game-over .js-lobby')!;
      expect(leave.textContent?.trim()).toBe('Leave room');
      leave.click();
      await settle();
      expect(socket.leaveParty).toHaveBeenCalledWith('7K4P');
      expect(navigate).toHaveBeenCalledWith(['/lobby']);
    });
  });

  describe('fair hints', () => {
    const cells = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.board .cell'));
    const hinted = () => cells().filter((c) => c.classList.contains('is-hint')).map((c) => c.textContent!.trim());
    const withHints = (hints: 'off' | 'three' | 'unlimited', over: Partial<PublicPartyState> = {}) =>
      playing({ settings: { turnSeconds: 30, botSpeed: 'normal', hints }, ...over });

    it('shows no Hint button when hints are off, or when it is not my turn', () => {
      render(withHints('off'));
      expect(el.querySelector('.js-hint')).toBeNull();
      update(withHints('three', { currentTurnUserId: 'maya' }));
      expect(el.querySelector('.js-hint')).toBeNull();
      update(withHints('three'));
      expect(el.querySelector('.js-hint')).not.toBeNull();
    });

    it('shows the hints left, asks on my turn, and marks the number until I call it', async () => {
      render(withHints('three'));
      const button = el.querySelector<HTMLButtonElement>('.js-hint')!;
      expect(text('.js-hint-left')).toBe('3');
      expect(button.getAttribute('aria-label')).toBe('Get a hint, 3 left');
      socket.emitWithAck.and.resolveTo({ ok: true, number: 14, reason: 'completes your 3rd line', left: 2 });
      button.click();
      await settle();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:hint', { roomCode: '7K4P' });
      expect(hinted()).toEqual(['14']);
      expect(cells()[13].getAttribute('aria-label')).toBe('Call 14, the hint');
      expect(text('.js-hint-note')).toBe('Try 14 · completes your 3rd line');
      expect(text('.js-hint-sr')).toBe('Hint: call 14. It completes your 3rd line.');
      // The server's count comes with the state.
      const used = (n: number) => [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', hintsUsed: n })];
      update(withHints('three', { players: used(1) }));
      expect(text('.js-hint-left')).toBe('2');
      // Calling anything clears it.
      update(withHints('three', { players: used(1), calledNumbers: [5], calls: calls([5]), currentTurnUserId: 'maya' }));
      expect(hinted()).toEqual([]);
      expect(el.querySelector('.js-hint-note')).toBeNull();
      expect(text('.js-hint-sr')).toBe('');
      update(withHints('three', { players: used(3), calledNumbers: [5, 6], calls: calls([5, 6]) }));
      expect(el.querySelector<HTMLButtonElement>('.js-hint')!.disabled).toBeTrue();
      expect(el.querySelector('.js-hint')!.getAttribute('aria-label')).toBe('No hints left this game');
    });

    it('has no count when unlimited, and says why when the server refuses', async () => {
      render(withHints('unlimited'));
      expect(el.querySelector('.js-hint-left')).toBeNull();
      socket.emitWithAck.and.resolveTo({ ok: false, error: 'Your turn ended before the hint was ready.' });
      el.querySelector<HTMLButtonElement>('.js-hint')!.click();
      await settle();
      expect(toasts.error).toHaveBeenCalledWith('Your turn ended before the hint was ready.');
      expect(hinted()).toEqual([]);
    });
  });

  describe('room settings', () => {
    const pressed = (sel: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>(sel)).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent!.trim());

    it('lets the host pick them in setup, starting from the defaults', () => {
      render(state({ adminUserId: 'me' }));
      expect(el.querySelectorAll('app-room-settings').length).toBe(1);
      expect(pressed('.js-turn')).toEqual(['30 s']);
      expect(pressed('.js-bots')).toEqual(['Normal']);
      el.querySelectorAll<HTMLButtonElement>('.js-turn')[0].click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: '7K4P', turnSeconds: 15 });
    });

    it('shows them read-only to everyone else', () => {
      render(state({ settings: { turnSeconds: 15, botSpeed: 'fast' } }));
      expect(el.querySelector('.js-turn')).toBeNull();
      expect(text('.js-turn-ro')).toBe('15 seconds');
      expect(text('.js-bots-ro')).toBe('Fast');
      expect(text('.js-hints-ro')).toBe('Off');
    });

    it('lets the host turn hints on: off, 3 per game or unlimited', () => {
      render(state({ adminUserId: 'me', settings: { turnSeconds: 30, botSpeed: 'normal', hints: 'three' } }));
      expect(pressed('.js-hints')).toEqual(['3 per game']);
      el.querySelector<HTMLButtonElement>('.js-hints[data-hints="unlimited"]')!.click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: '7K4P', hints: 'unlimited' });
    });

    it('shows the card beside the board while I arrange it too', () => {
      render(state({ adminUserId: 'me', players: [p({ userId: 'me', displayName: 'Ben', role: 'admin', ready: false })] }));
      // One for phones under the board, one in the desktop side column; CSS shows one of them.
      expect(el.querySelectorAll('app-room-settings').length).toBe(2);
      expect(el.querySelectorAll('app-room-settings.rs--mobile').length).toBe(1);
    });

    it('sums them up in the game, with the bot pace only when bots play', () => {
      render(playing({ settings: { turnSeconds: 15, botSpeed: 'fast' } }));
      expect(text('.js-settings-summary')).toBe('15 s turns');
      expect(el.querySelector('app-room-settings')).toBeNull();
      update(
        playing({
          settings: { turnSeconds: 15, botSpeed: 'fast' },
          players: [...state().players, p({ userId: 'bot-1', displayName: 'Bot', bot: { level: 'easy' } })],
        }),
      );
      expect(text('.js-settings-summary')).toBe('15 s turns · Fast bots');
    });

    it('shows them at the top of How to play from the room menu (phones hide the line in the game)', () => {
      render(playing({ settings: { turnSeconds: 15, botSpeed: 'fast' } }));
      el.querySelector<HTMLButtonElement>('[aria-label="Room menu"]')!.click();
      fixture.detectChanges();
      const howTo = Array.from(document.querySelectorAll<HTMLButtonElement>('.menu__item')).find((b) => b.textContent!.includes('How to play'))!;
      howTo.click();
      expect(dialogs.open).toHaveBeenCalledWith(HowToPlayComponent, { data: { rules: '15 s turns' } });
    });

    it('counts down from the room turn limit', () => {
      render(playing({ turnEndsAt: Date.now() + 50_000 }));
      expect(fixture.componentInstance.secondsLeft()!).toBeLessThanOrEqual(30);
      update(playing({ turnEndsAt: Date.now() + 50_000, settings: { turnSeconds: 60, botSpeed: 'normal' } }));
      expect(fixture.componentInstance.secondsLeft()!).toBeGreaterThan(45);
      expect(fixture.componentInstance.turnSeconds()).toBe(60);
    });

    it('names the room turn limit when a turn is auto-called', () => {
      const fast = { turnSeconds: 15 as const, botSpeed: 'normal' as const };
      render(playing({ currentTurnUserId: 'maya', settings: fast }));
      update(playing({ currentTurnUserId: 'me', settings: fast, calledNumbers: [16], calls: calls([16], 'maya', true) }));
      expect(toasts.warn).toHaveBeenCalledOnceWith('Auto-called 16 for Maya', { icon: 'bolt', detail: "Maya's 15 seconds ran out." });
      update(playing({ currentTurnUserId: 'maya', settings: fast, calledNumbers: [16, 3], calls: [...calls([16], 'maya', true), ...calls([3], 'me', true)] }));
      expect(toasts.warn).toHaveBeenCalledWith('We called 3 for you', { icon: 'bolt', detail: 'Your 15 seconds ran out.' });
    });
  });
  describe('God mode', () => {
    const cells = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.board .cell'));
    const holder = (on: boolean, over: Partial<PublicPartyState> = {}) => playing({ yourGodMode: { on }, ...over });

    beforeEach(() => {
      socket.live = new FakeLive();
    });

    it('leaves no trace for a player without it', () => {
      render(playing());
      expect(el.querySelector('app-god-mode')).toBeNull();
      expect(el.querySelector('.js-game-options')).toBeNull();
      expect(el.querySelector('.gm-hint')).toBeNull();
      expect(el.querySelector('.cell.is-swap')).toBeNull();
      expect(el.textContent).not.toMatch(/god|swap/i);
    });

    it('gives a holder the options menu, off at first, with taps still calling', () => {
      render(holder(false));
      expect(el.querySelector('.board-head .js-game-options')?.getAttribute('aria-label')).toBe('Game options');
      expect(el.querySelector('.gm-hint')).toBeNull();
      cells()[4].click();
      expect(socket.callNumber).toHaveBeenCalledWith('7K4P', 5);
      expect(socket.live!.emit).not.toHaveBeenCalled();
    });

    it('switches it on from the menu', async () => {
      render(holder(false));
      el.querySelector<HTMLButtonElement>('.js-game-options')!.click();
      fixture.detectChanges();
      const item = document.querySelector<HTMLButtonElement>('.js-god-mode')!;
      expect(item.getAttribute('role')).toBe('menuitemcheckbox');
      expect(item.getAttribute('aria-checked')).toBe('false');
      expect(item.textContent).toContain('God mode');
      item.click();
      expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:godMode', { roomCode: '7K4P', on: true }, jasmine.any(Function));
      socket.live!.acks[0](null, { ok: true, on: true });
      await settle();
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it('while on, two taps swap those numbers instead of calling', () => {
      render(holder(true));
      expect(text('.gm-hint')).toBe('Tap two numbers to swap');
      expect(cells()[0].getAttribute('aria-label')).toBe('Pick 1 to swap');
      expect(cells()[0].getAttribute('aria-pressed')).toBe('false');

      cells()[0].click();
      fixture.detectChanges();
      expect(cells()[0].classList).toContain('is-swap-pick');
      expect(cells()[0].getAttribute('aria-pressed')).toBe('true');
      expect(cells()[0].getAttribute('aria-label')).toBe('1, picked to swap');
      expect(cells()[7].getAttribute('aria-label')).toBe('Swap with 8');

      cells()[7].click();
      fixture.detectChanges();
      expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:swap', { roomCode: '7K4P', a: 0, b: 7 }, jasmine.any(Function));
      expect(socket.callNumber).not.toHaveBeenCalled();
      expect(el.querySelector('.cell.is-swap-pick')).toBeNull();
    });

    it('a second tap on the picked cell just drops the pick', () => {
      render(holder(true));
      cells()[3].click();
      fixture.detectChanges();
      cells()[3].click();
      fixture.detectChanges();
      expect(el.querySelector('.cell.is-swap-pick')).toBeNull();
      expect(socket.live!.emit).not.toHaveBeenCalled();
    });

    it('says why when the server refuses a swap', async () => {
      render(holder(true));
      cells()[0].click();
      cells()[1].click();
      socket.live!.acks[0](null, { ok: false, error: 'Too fast. Wait a moment.' });
      await settle();
      expect(toasts.error).toHaveBeenCalledWith('Too fast. Wait a moment.');
    });

    it('drops a pick when it is switched off, and ignores taps while offline', () => {
      render(holder(true));
      cells()[2].click();
      fixture.detectChanges();
      update(holder(false));
      expect(el.querySelector('.cell.is-swap-pick')).toBeNull();
      expect(el.querySelector('.gm-hint')).toBeNull();

      update(holder(true));
      socket.connected.set(false);
      fixture.detectChanges();
      cells()[0].click();
      cells()[1].click();
      expect(socket.live!.emit).not.toHaveBeenCalled();
    });

    describe('suggestions', () => {
      const suggesting = (over: Partial<PublicPartyState> = {}) => holder(false, { yourSuggestion: { best: 14, avoid: [3, 9] }, ...over });
      const openMenu = () => {
        el.querySelector<HTMLButtonElement>('.js-game-options')!.click();
        fixture.detectChanges();
        return document.querySelector<HTMLButtonElement>('.js-god-suggest')!;
      };

      it('are off at first: a switch in the menu, nothing on the board', () => {
        render(holder(false));
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
        const item = openMenu();
        expect(item.getAttribute('role')).toBe('menuitemcheckbox');
        expect(item.getAttribute('aria-checked')).toBe('false');
        expect(item.textContent).toContain('Suggestions');
        expect(document.querySelector('.gm-tip')).toBeNull();
      });

      it('switch on from the menu', async () => {
        render(holder(false));
        openMenu().click();
        expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:godSuggest', { roomCode: '7K4P', on: true }, jasmine.any(Function));
        socket.live!.acks[0](null, { ok: true, on: true });
        await settle();
        expect(toasts.error).not.toHaveBeenCalled();
      });

      it('switch off again, and say why when the server refuses', async () => {
        render(suggesting());
        const item = openMenu();
        expect(item.getAttribute('aria-checked')).toBe('true');
        item.click();
        expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:godSuggest', { roomCode: '7K4P', on: false }, jasmine.any(Function));
        socket.live!.acks[0](null, { ok: false, error: 'Not allowed.' });
        await settle();
        expect(toasts.error).toHaveBeenCalledWith('Not allowed.');
      });

      it('mark the suggested number softly and the ones to avoid quietly, and name it in the menu', () => {
        render(suggesting());
        expect(cells().filter((c) => c.classList.contains('is-tip')).map((c) => c.textContent!.trim())).toEqual(['14']);
        expect(cells().filter((c) => c.classList.contains('is-avoid')).map((c) => c.textContent!.trim())).toEqual(['3', '9']);
        // Taps still call, the suggested number included.
        cells()[13].click();
        expect(socket.callNumber).toHaveBeenCalledWith('7K4P', 14);
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Try 14');
      });

      it('show on the board only on my turn, never on a called number, and go when switched off', () => {
        render(suggesting({ currentTurnUserId: 'maya' }));
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
        update(suggesting({ calledNumbers: [3], calls: calls([3], 'maya') }));
        expect(el.querySelectorAll('.cell.is-tip').length).toBe(1);
        expect(cells()[2].classList).not.toContain('is-avoid');
        expect(cells()[8].classList).toContain('is-avoid');
        update(holder(false));
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
      });

      it('off my turn: the switch stays on, with no tip in the menu and nothing on the board', () => {
        // The server sends an empty suggestion off the holder's turn.
        render(suggesting({ currentTurnUserId: 'maya', yourSuggestion: { best: null, avoid: [] } }));
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
        const item = openMenu();
        expect(item.getAttribute('aria-checked')).toBe('true');
        expect(item.querySelector('.gm-tip')).toBeNull();
        // Even a full one would stay hidden until my turn.
        update(suggesting({ currentTurnUserId: 'maya' }));
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
        expect(document.querySelector('.js-god-suggest .gm-tip')).toBeNull();
        update(suggesting());
        expect(document.querySelector('.js-god-suggest .gm-tip')?.textContent?.trim()).toBe('Try 14');
      });

      it('name the win chance in the menu when the server sends one', () => {
        render(suggesting({ yourSuggestion: { best: 14, avoid: [3, 9], winPercent: 63 } }));
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Try 14 · 63%');
      });

      it('with God mode on, mark the two cells to swap and say so, instead of a number', () => {
        render(holder(true, { yourSuggestion: { best: null, avoid: [], swap: { a: 4, b: 20, left: 1 } } }));
        const marked = cells().filter((c) => c.classList.contains('is-swap-tip')).map((c) => c.textContent!.trim());
        expect(marked).toEqual(['5', '21']);
        expect(el.querySelector('.cell.is-tip')).toBeNull();
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Swap the marked pair');
      });

      it('never mark a swap while God mode is off', () => {
        render(holder(false, { yourSuggestion: { best: 14, avoid: [], swap: { a: 4, b: 20, left: 1 } } }));
        expect(el.querySelector('.cell.is-swap-tip')).toBeNull();
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Try 14');
      });

      it('lead with one action above the board: the call, its win chance and its lead over the next best', () => {
        render(suggesting({ yourSuggestion: { best: 14, avoid: [3, 9], winPercent: 63, gainPercent: 12 } }));
        expect(text('.js-gm-act')).toBe('Call 14 · 63% · +12');
        expect(el.querySelector('.board-head__lines')!.classList).toContain('vh');
        expect(el.querySelector('.js-gm-swap')).toBeNull();
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Try 14 · 63% · +12');
      });

      it('name no chance or lead when the server does not know them', () => {
        render(suggesting());
        expect(text('.js-gm-act')).toBe('Call 14');
        update(suggesting({ currentTurnUserId: 'maya' }));
        expect(el.querySelector('.js-gm-act')).toBeNull();
      });

      it('off my turn with God mode on: the swap to make, one at a time, with a one-tap button', async () => {
        render(holder(true, { currentTurnUserId: 'maya', yourSuggestion: { best: null, avoid: [], swap: { a: 4, b: 20, left: 3, wins: true } } }));
        expect(cells().filter((c) => c.classList.contains('is-swap-tip')).map((c) => c.textContent!.trim())).toEqual(['5', '21']);
        expect(text('.js-gm-act')).toBe('Swap 5 ⇄ 21 · 3 swaps left');
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid')).toBeNull();
        el.querySelector<HTMLButtonElement>('.js-gm-swap')!.click();
        expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:swap', { roomCode: '7K4P', a: 4, b: 20 }, jasmine.any(Function));
        socket.live!.acks[0](null, { ok: true });
        await settle();
        expect(toasts.error).not.toHaveBeenCalled();
        update(holder(true, { currentTurnUserId: 'maya', yourSuggestion: { best: null, avoid: [], swap: { a: 7, b: 9, left: 1, wins: true } } }));
        expect(text('.js-gm-act')).toBe('Swap 8 ⇄ 10 · completes your board');
        expect(openMenu().querySelector('.gm-tip')?.textContent?.trim()).toBe('Swap the marked pair');
      });

      it('a staging swap says no more than the pair', () => {
        render(holder(true, { yourSuggestion: { best: 14, avoid: [], swap: { a: 4, b: 20, left: 1, wins: false } } }));
        expect(text('.js-gm-act')).toBe('Swap 5 ⇄ 21');
      });

      it('off my turn with God mode off: no swap, no action', () => {
        render(holder(false, { currentTurnUserId: 'maya', yourSuggestion: { best: null, avoid: [], swap: { a: 4, b: 20, left: 2, wins: true } } }));
        expect(el.querySelector('.cell.is-swap-tip, .js-gm-act, .js-gm-swap')).toBeNull();
      });

      it('leave no trace for a player without God mode, even if a state carried one', () => {
        render(playing({ yourSuggestion: { best: 14, avoid: [3] } }));
        expect(el.querySelector('app-god-mode')).toBeNull();
        expect(el.querySelector('.cell.is-tip, .cell.is-avoid, .gm-tip')).toBeNull();
      });
    });

    describe('swap log', () => {
      const openLog = () => {
        el.querySelector<HTMLButtonElement>('.js-game-options')!.click();
        fixture.detectChanges();
        return document.querySelector<HTMLElement>('.js-swap-log');
      };
      const lines = () => Array.from(document.querySelectorAll('.js-swap-log li')).map((li) => li.textContent!.trim());

      it('lists my swaps in the menu, newest first, with the call each came after', () => {
        render(
          holder(true, {
            calledNumbers: [16, 3, 31],
            yourSwapLog: [
              { numbers: [4, 9], afterCalls: 0 },
              { numbers: [14, 22], afterCalls: 2 },
            ],
          })
        );
        const log = openLog()!;
        expect(log.getAttribute('role')).toBe('group');
        expect(document.getElementById(log.getAttribute('aria-labelledby')!)?.textContent).toBe('Your swaps');
        expect(lines()).toEqual(['14 ⇄ 22, after call 2 (3)', '4 ⇄ 9, before the first call']);
      });

      it('shows no log before the first swap', () => {
        render(holder(true));
        openLog();
        expect(document.querySelector('.js-swap-log')).toBeNull();
        expect(document.querySelector('.js-god-mode')).not.toBeNull();
      });

      it('leaves no trace for a player without God mode, even if a state carried one', () => {
        render(playing({ yourSwapLog: [{ numbers: [4, 9], afterCalls: 0 }] }));
        expect(el.querySelector('app-god-mode, .js-swap-log')).toBeNull();
        expect(el.textContent).not.toMatch(/swap/i);
      });
    });

    it('is gone once I quit', () => {
      render(holder(true, { players: [p({ userId: 'maya', displayName: 'Maya', role: 'admin' }), p({ userId: 'me', displayName: 'Ben', quit: true })] }));
      expect(el.querySelector('.gm-hint')).toBeNull();
      expect(el.querySelector('.cell.is-swap')).toBeNull();
    });
  });

  describe('offline (a game against bots in this tab)', () => {
    const bot = (over: Partial<PublicPlayer> = {}) => p({ userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'easy' }, ...over });
    const local = (over: Partial<PublicPartyState> = {}) =>
      state({ adminUserId: 'local-me', practice: true, players: [p({ userId: 'local-me', displayName: 'Ava', ready: false }), bot()], ...over });

    beforeEach(() => {
      Object.assign(socket, { offline: true, homeUrl: '/offline', localPlayerId: 'local-me' });
    });

    it('seats you by your local id, with no invites, reactions or connection banner', () => {
      render(local());
      expect(fixture.componentInstance.meId()).toBe('local-me');
      expect(fixture.componentInstance.isHost()).toBeTrue();
      expect(el.querySelector('[aria-label="Invite players"]')).toBeNull();
      expect(el.querySelector('app-room-invite')).toBeNull();
      expect(el.querySelector('.room__invite-m')).toBeNull();
      expect(el.querySelector('app-reactions')).toBeNull();
      expect(el.querySelector('app-connection-banner')).toBeNull();
    });

    it('gives no hints, even with hints on in the settings', () => {
      render(local({ status: 'in_progress', currentTurnUserId: 'local-me', turnEndsAt: Date.now() + 20_000, settings: { turnSeconds: 30, botSpeed: 'normal', hints: 'unlimited' } }));
      expect(fixture.componentInstance.canHint()).toBeFalse();
      expect(el.querySelector('app-hint')).toBeNull();
    });

    it('goes back to the offline page, not the lobby', async () => {
      render(local({ status: 'finished', winnerUserIds: ['local-me'], calls: calls([1, 2, 3], 'local-me') }));
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      const back = el.querySelector<HTMLButtonElement>('app-game-over .js-lobby')!;
      expect(back.textContent?.trim()).toBe('Back to offline games');
      expect(text('app-game-over .js-practice')).toBe('Offline game: kept on this device only, not in your history or stats.');
      back.click();
      await settle();
      expect(socket.leaveParty).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith(['/offline']);
    });

    it('sends you to the offline page when the room is gone', async () => {
      socket.joinParty.and.resolveTo({ ok: false, error: 'That offline game has ended.' });
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      render(null);
      await settle();
      expect(navigate).toHaveBeenCalledWith(['/offline']);
    });
  });
});
