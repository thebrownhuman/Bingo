import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { DEFAULT_SEATS, LobbyComponent } from './lobby.component';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { AdminService, ManagedUser } from '../../core/admin.service';
import { PlayerProfile, PlayerProfileService } from '../../core/player-profile.service';
import { FlashService } from '../../core/flash.service';
import { AuthUser, PublicPartyState, Role } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import { ToastService } from '../../ui/toast.service';
import { DialogRef } from '@angular/cdk/dialog';
import { of } from 'rxjs';
import { BotLevelDialogComponent } from '../../components/bot-level/bot-level-dialog.component';
import { QrScannerDialogComponent } from '../../components/qr-scanner/qr-scanner-dialog.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

class FakeSocket {
  readonly connected = signal(true);
  readonly gameNightEvent = signal<unknown>(null);
  readonly openGameNight = jasmine.createSpy('openGameNight').and.resolveTo({ ok: true, roomCode: 'Q7RM', invited: 0 });
  readonly state = signal<PublicPartyState | null>(null);
  readonly liveRoomCode = signal<string | null>(null);
  readonly reconnecting = signal(false);
  readonly connect = jasmine.createSpy('connect');
  readonly disconnect = jasmine.createSpy('disconnect');
  readonly createParty = jasmine.createSpy('createParty').and.resolveTo({ ok: true, roomCode: 'Q7RM' });
  readonly joinParty = jasmine.createSpy('joinParty').and.resolveTo({ ok: true });
  readonly startPractice = jasmine.createSpy('startPractice').and.resolveTo({ ok: true, roomCode: 'B0T5' });
}

const PROFILE: PlayerProfile = {
  username: 'ben',
  displayName: 'Ben',
  gamesPlayed: 4,
  gamesWon: 1,
  games: [
    { roomCode: 'AB12', playedAt: new Date().toISOString(), opponents: ['Maya', 'Theo'], won: true },
    { roomCode: 'CD34', playedAt: new Date().toISOString(), opponents: ['Maya'], won: false },
  ],
} as PlayerProfile;

describe('LobbyComponent', () => {
  let socket: FakeSocket;
  let admin: jasmine.SpyObj<AdminService>;
  let profiles: jasmine.SpyObj<PlayerProfileService>;
  let dialogs: jasmine.SpyObj<AppDialog>;
  let router: Router;
  let fixture: ComponentFixture<LobbyComponent>;
  let el: HTMLElement;

  async function setup(role: Role = 'player', profile: PlayerProfile = PROFILE, flash?: string): Promise<void> {
    socket = new FakeSocket();
    admin = jasmine.createSpyObj<AdminService>('AdminService', ['listUsers', 'createPlayer', 'deletePlayer', 'changePlayerPassword', 'setGodMode']);
    admin.listUsers.and.resolveTo([
      { id: 'u1', username: 'maya', displayName: 'Maya', role: 'player' },
      { id: 'u0', username: 'root', displayName: 'Root', role: 'super_admin' },
    ] as ManagedUser[]);
    profiles = jasmine.createSpyObj<PlayerProfileService>('PlayerProfileService', ['getProfile']);
    profiles.getProfile.and.resolveTo(profile);
    dialogs = jasmine.createSpyObj<AppDialog>('AppDialog', ['open', 'confirm', 'closeAll']);
    await TestBed.configureTestingModule({
      imports: [LobbyComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: SocketService, useValue: socket },
        { provide: AdminService, useValue: admin },
        { provide: PlayerProfileService, useValue: profiles },
        { provide: AppDialog, useValue: dialogs },
      ],
    }).compileComponents();
    const user: AuthUser = { userId: 'me', username: 'ben', displayName: 'Ben', role };
    TestBed.inject(AuthService).current.set({ token: 't', user });
    if (flash) TestBed.inject(FlashService).set(flash);
    router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(LobbyComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  /** The bot picker loads on first use: wait for it. */
  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(check()).toBeTrue();
  }

  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const btn = (sel: string) => el.querySelector<HTMLButtonElement>(sel)!;

  it('greets the player and connects', async () => {
    await setup();
    expect(socket.connect).toHaveBeenCalled();
    expect(text('.lobby__hello .eyebrow')).toBe('Signed in as Ben');
    expect(text('.lobby__hello h1')).toBe('Ready for a game?');
    expect(el.querySelector('.lobby__return')).toBeNull();
    expect(el.querySelector('.lobby__admin')).toBeNull();
  });

  it('opens the leaderboard from the top bar and from the stats card', async () => {
    await setup();
    btn('.js-leaderboard').click();
    expect(router.navigate).toHaveBeenCalledWith(['/leaderboard']);
    expect(btn('.js-leaderboard').getAttribute('aria-label')).toBe('Leaderboard');
    (router.navigate as jasmine.Spy).calls.reset();
    btn('.js-leaderboard-card').click();
    expect(router.navigate).toHaveBeenCalledWith(['/leaderboard']);
  });

  it('steps seats between 2 and 8 and creates a party with them', async () => {
    await setup();
    const seats = () => text('.stepper output');
    expect(seats()).toBe(String(DEFAULT_SEATS));

    for (let i = 0; i < 10; i++) btn('.js-more').click();
    fixture.detectChanges();
    expect(seats()).toBe('8');
    expect(btn('.js-more').disabled).toBeTrue();

    for (let i = 0; i < 10; i++) btn('.js-fewer').click();
    fixture.detectChanges();
    expect(seats()).toBe('2');
    expect(btn('.js-fewer').disabled).toBeTrue();
    expect(btn('.js-fewer').getAttribute('aria-label')).toBe('Fewer seats');

    btn('.js-more').click();
    btn('.js-create').click();
    await settle();
    expect(socket.createParty).toHaveBeenCalledOnceWith(3);
    expect(router.navigate).toHaveBeenCalledWith(['/room', 'Q7RM']);
  });

  it('starts a practice game against a bot at the level picked', async () => {
    await setup();
    dialogs.open.and.returnValue({ closed: of('hard') } as unknown as DialogRef<unknown, unknown>);
    btn('.js-practice').click();
    await waitFor(() => socket.startPractice.calls.count() > 0);
    expect(dialogs.open.calls.mostRecent().args[0]).toBe(BotLevelDialogComponent);
    expect(socket.startPractice).toHaveBeenCalledOnceWith('hard');
    await settle();
    expect(router.navigate).toHaveBeenCalledWith(['/room', 'B0T5']);
  });

  it('does nothing when the bot picker is cancelled, and shows a refused practice', async () => {
    await setup();
    dialogs.open.and.returnValue({ closed: of(undefined) } as unknown as DialogRef<unknown, unknown>);
    btn('.js-practice').click();
    await waitFor(() => dialogs.open.calls.count() > 0);
    await settle();
    expect(socket.startPractice).not.toHaveBeenCalled();

    dialogs.open.and.returnValue({ closed: of('easy') } as unknown as DialogRef<unknown, unknown>);
    socket.startPractice.and.resolveTo({ ok: false, error: 'All practice bots are busy right now (50 games). Try again in a minute.' });
    btn('.js-practice').click();
    await waitFor(() => socket.startPractice.calls.count() > 0);
    await settle();
    expect(text('.lobby__create [role="alert"]')).toBe('All practice bots are busy right now (50 games). Try again in a minute.');
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('shows why a party could not be created', async () => {
    await setup();
    socket.createParty.and.resolveTo({ ok: false });
    btn('.js-create').click();
    await settle();
    expect(text('.lobby__create [role="alert"]')).toBe('Could not create a party.');
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('joins with an upper-cased code, and asks for one when empty', async () => {
    await setup();
    btn('.js-join').click();
    await settle();
    expect(text('.lobby__join .field__error')).toBe('Enter a room code.');
    expect(socket.joinParty).not.toHaveBeenCalled();

    const input = el.querySelector<HTMLInputElement>('.lobby__join input')!;
    input.value = 'k7p4';
    input.dispatchEvent(new Event('input'));
    btn('.js-join').click();
    await settle();
    expect(socket.joinParty).toHaveBeenCalledWith('K7P4');
    expect(router.navigate).toHaveBeenCalledWith(['/room', 'K7P4']);
  });

  it('shows a carried-over error from the room screen', async () => {
    await setup('player', PROFILE, 'That room is full.');
    expect(text('.lobby__join .field__error')).toBe('That room is full.');
  });

  it('Scan to join opens the scanner dialog; "type instead" focuses the code box', async () => {
    await setup();
    dialogs.open.and.returnValue({ closed: of('type') } as unknown as DialogRef<unknown, unknown>);
    btn('.js-scan').click();
    await until(() => dialogs.open.calls.count() > 0 && document.activeElement === el.querySelector('.lobby__join input'));
    expect(dialogs.open.calls.mostRecent().args[0]).toBe(QrScannerDialogComponent);
    expect(document.activeElement).toBe(el.querySelector('.lobby__join input'));
  });

  it('disables Scan to join while in a party', async () => {
    await setup();
    socket.liveRoomCode.set('7K4P');
    await settle();
    expect(btn('.js-scan').disabled).toBeTrue();
  });

  it('offers a way back into a live game and blocks hosting another', async () => {
    await setup();
    socket.liveRoomCode.set('7K4P');
    socket.state.set({
      roomCode: '7K4P',
      status: 'in_progress',
      maxPlayers: 4,
      players: [{ userId: 'me' }, { userId: 'maya' }, { userId: 'theo' }],
    } as PublicPartyState);
    fixture.detectChanges();

    expect(text('.lobby__return h2')).toBe("You're still in room 7K4P");
    expect(text('.lobby__return p')).toBe('Game in progress · 3 players');
    expect(btn('.js-create').disabled).toBeTrue();
    expect(btn('.js-join').disabled).toBeTrue();
    expect(text('#leave-h')).toBe('Leave room 7K4P before you host or join another.');

    btn('.js-return').click();
    expect(router.navigate).toHaveBeenCalledWith(['/room', '7K4P']);
  });

  it('offers results for a finished game I was still in', async () => {
    await setup();
    socket.state.set({ roomCode: '7K4P', status: 'finished', players: [{ userId: 'me', quit: false }] } as PublicPartyState);
    fixture.detectChanges();
    expect(text('.lobby__return h2')).toBe('Your game in 7K4P finished');
    expect(text('.js-return')).toBe('See results');
  });

  it('shows stats and the last three games', async () => {
    await setup();
    expect(text('.stats')).toContain('4');
    expect(el.querySelectorAll('.games li').length).toBe(2);
    expect(text('.games li')).toContain('With Maya & Theo');
  });

  it('shows an empty state before the first game', async () => {
    await setup('player', { ...PROFILE, gamesPlayed: 0, gamesWon: 0, games: [] });
    expect(text('.empty h2')).toBe('No games yet');
  });

  describe('as admin', () => {
    it('lists accounts, with reset and delete for players only', async () => {
      await setup('admin');
      const rows = el.querySelectorAll('.prow');
      expect(rows.length).toBe(2);
      expect(rows[0].textContent).toContain('Reset password');
      expect(rows[1].textContent).toContain('Super admin');
      expect(rows[1].querySelector('button')).toBeNull();
    });

    it('has a God mode toggle on player rows only', async () => {
      await setup('admin');
      const rows = el.querySelectorAll('.prow');
      const toggle = rows[0].querySelector<HTMLInputElement>('.js-god-mode-toggle')!;
      expect(toggle.getAttribute('aria-label')).toBe('God mode for Maya');
      expect(toggle.getAttribute('role')).toBe('switch');
      expect(toggle.checked).toBeFalse();
      expect(rows[1].querySelector('.js-god-mode-toggle')).toBeNull();
    });

    it('grants and revokes God mode', async () => {
      await setup('admin');
      admin.setGodMode.and.resolveTo();
      const toggle = el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!;
      toggle.click();
      await settle();
      expect(admin.setGodMode).toHaveBeenCalledWith('u1', true);
      expect(el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!.checked).toBeTrue();

      el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!.click();
      await settle();
      expect(admin.setGodMode).toHaveBeenCalledWith('u1', false);
      expect(el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!.checked).toBeFalse();
    });

    it('shows a granted player as on, and puts the switch back when the change fails', async () => {
      await setup('admin');
      admin.listUsers.and.resolveTo([{ id: 'u1', username: 'maya', displayName: 'Maya', role: 'player', godMode: true }]);
      admin.setGodMode.and.rejectWith(new Error('offline'));
      fixture.componentInstance['refreshUsers']();
      await settle();
      const toggle = el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!;
      expect(toggle.checked).toBeTrue();
      toggle.click();
      await settle();
      expect(admin.setGodMode).toHaveBeenCalledWith('u1', false);
      expect(el.querySelector<HTMLInputElement>('.js-god-mode-toggle')!.checked).toBeTrue();
      expect(text('.notice--error')).toContain('Could not change God mode.');
    });

    it('confirms before deleting an account', async () => {
      await setup('admin');
      dialogs.confirm.and.resolveTo(true);
      admin.deletePlayer.and.resolveTo();
      btn('[aria-label="Delete Maya\'s account"]').click();
      await settle();
      const opts = dialogs.confirm.calls.mostRecent().args[0];
      expect(opts.title).toBe("Delete Maya's account?");
      expect(opts.destructive).toBeTrue();
      expect(admin.deletePlayer).toHaveBeenCalledWith('u1');
      expect(admin.listUsers).toHaveBeenCalledTimes(2);
    });

    it('checks the password rules before resetting', async () => {
      await setup('admin');
      const reset = Array.from(el.querySelectorAll<HTMLButtonElement>('.prow button')).find((b) => b.textContent?.includes('Reset'))!;
      reset.click();
      fixture.detectChanges();
      expect(text('.prow__s')).toBe('Resetting password');

      const input = el.querySelector<HTMLInputElement>('.prow__form input')!;
      input.value = 'short';
      input.dispatchEvent(new Event('input'));
      el.querySelector<HTMLFormElement>('.prow__form')!.dispatchEvent(new Event('submit'));
      await settle();
      expect(text('.prow__form .field__error')).toBe('Password must be at least 10 characters.');
      expect(admin.changePlayerPassword).not.toHaveBeenCalled();

      admin.changePlayerPassword.and.resolveTo();
      input.value = 'a much longer password';
      input.dispatchEvent(new Event('input'));
      el.querySelector<HTMLFormElement>('.prow__form')!.dispatchEvent(new Event('submit'));
      await settle();
      expect(admin.changePlayerPassword).toHaveBeenCalledWith('u1', 'a much longer password');
      expect(el.querySelector('.prow__form')).toBeNull();
    });

    it('adds a player', async () => {
      await setup('admin');
      const toasts = TestBed.inject(ToastService);
      spyOn(toasts, 'success');
      admin.createPlayer.and.resolveTo({} as ManagedUser);
      btn('.js-add').click();
      await settle();
      const inputs = el.querySelectorAll<HTMLInputElement>('.lobby__add input');
      ['Priya', 'priya', 'correct horse battery'].forEach((v, i) => {
        inputs[i].value = v;
        inputs[i].dispatchEvent(new Event('input'));
      });
      el.querySelector<HTMLFormElement>('.lobby__add')!.dispatchEvent(new Event('submit'));
      await settle();
      expect(admin.createPlayer).toHaveBeenCalledWith('priya', 'correct horse battery', 'Priya');
      expect(toasts.success).toHaveBeenCalledWith('Added Priya', jasmine.objectContaining({ detail: 'They sign in as priya, then choose their own password.' }));
      expect(el.querySelector('.lobby__add')).toBeNull();
    });
  });
});
