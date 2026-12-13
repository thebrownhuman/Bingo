import { ApplicationRef, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { PublicPartyState, PublicPlayer } from '../../core/models';
import { SocketService } from '../../core/socket.service';
import { InvitePopupService, parseInvite } from './invite-popup';

@Component({ template: '' })
class BlankComponent {}

/** Dialogs render in the CDK overlay container, outside any fixture. */
function popup(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.cdk-overlay-container [role="alertdialog"]');
}
const popupText = () => popup()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const button = (sel: string) => document.querySelector<HTMLButtonElement>(`.cdk-overlay-container ${sel}`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Lets the dialog container render its role and labels. */
const settle = async () => {
  TestBed.inject(ApplicationRef).tick();
  await sleep(0);
};

function player(userId: string, over: Partial<PublicPlayer> = {}): PublicPlayer {
  return { userId, displayName: userId, role: 'player', ready: true, connected: true, linesCompleted: 0, quit: false, ...over } as PublicPlayer;
}

function roomState(roomCode: string, status: PublicPartyState['status'], players: PublicPlayer[]): PublicPartyState {
  return { roomCode, adminUserId: players[0].userId, status, maxPlayers: 6, players, currentTurnUserId: null, calledNumbers: [], calls: [], winnerUserIds: [], turnEndsAt: null, yourLayout: [] } as unknown as PublicPartyState;
}

describe('InvitePopupService', () => {
  let service: InvitePopupService;
  let socket: SocketService;
  let router: Router;

  const invite = (roomCode = 'AB12', fromName = 'Maya', ttl = 60_000) => ({ roomCode, fromName, expiresAt: Date.now() + ttl });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'lobby', component: BlankComponent },
          { path: 'room/:code', component: BlankComponent },
          { path: 'join/:code', component: BlankComponent },
        ]),
        provideHttpClient(),
      ],
    }).compileComponents();
    TestBed.inject(AuthService).current.set({ token: 't', user: { userId: 'me', username: 'ben', displayName: 'Ben', role: 'player' } });
    service = TestBed.inject(InvitePopupService);
    socket = TestBed.inject(SocketService);
    router = TestBed.inject(Router);
    await router.navigateByUrl('/lobby');
  });

  afterEach(() => {
    service.dismiss();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  it('shows who invites you to which room, as a labelled alertdialog with Join and Not now', async () => {
    service.present(invite());
    await settle();
    const dialog = popup()!;
    expect(dialog).not.toBeNull();
    expect(popupText()).toContain('Maya invites you to join room AB12.');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Join a game?');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('Maya invites you');
    expect(button('.js-invite-join')?.textContent?.trim()).toBe('Join');
    expect(button('.js-cancel')?.textContent?.trim()).toBe('Not now');
  });

  it('replaces an older invite with a newer one: only one at a time', async () => {
    service.present(invite('AB12', 'Maya'));
    service.present(invite('CD34', 'Lena'));
    await settle();
    expect(document.querySelectorAll('.cdk-overlay-container [role="alertdialog"]').length).toBe(1);
    expect(popupText()).toContain('Lena invites you to join room CD34.');
  });

  it('closes by itself when the invite expires, and ignores one already expired', async () => {
    service.present(invite('AB12', 'Maya', 60));
    await settle();
    expect(popup()).not.toBeNull();
    await sleep(150);
    expect(popup()).toBeNull();
    service.present(invite('AB12', 'Maya', -1));
    await settle();
    expect(popup()).toBeNull();
  });

  it("counts the time left from the server's send time, whatever this device's clock says", async () => {
    // A phone clock five minutes fast: by its own clock the invite expired long ago.
    const serverNow = Date.now() - 5 * 60_000;
    service.present({ roomCode: 'AB12', fromName: 'Maya', expiresAt: serverNow + 60_000, serverNow });
    await settle();
    expect(popup()).not.toBeNull();
    service.dismiss();
    await settle();

    // ...and it still closes when its own time is up.
    const slow = Date.now() + 5 * 60_000;
    service.present({ roomCode: 'AB12', fromName: 'Maya', expiresAt: slow + 60, serverNow: slow });
    await settle();
    expect(popup()).not.toBeNull();
    await sleep(150);
    expect(popup()).toBeNull();
  });

  it('waits behind the signed-in-elsewhere and signed-out dialogs', async () => {
    socket.sessionConflict.set(true);
    service.present(invite());
    await settle();
    expect(popup()).toBeNull();
    socket.sessionConflict.set(false);
    socket.sessionKicked.set(true);
    service.present(invite());
    await settle();
    expect(popup()).toBeNull();
  });

  it('is not shown while I play a game in progress, or for the room I am already in', async () => {
    socket.state.set(roomState('ZZ99', 'in_progress', [player('host'), player('me')]));
    service.present(invite());
    await settle();
    expect(popup()).toBeNull();

    // Quit that game and watching: invites are welcome again.
    socket.state.set(roomState('ZZ99', 'in_progress', [player('host'), player('me', { quit: true })]));
    service.present(invite());
    await settle();
    expect(popup()).not.toBeNull();
    service.dismiss();
    await sleep(0);

    socket.state.set(roomState('AB12', 'setup', [player('host'), player('me')]));
    service.present(invite('AB12'));
    await settle();
    expect(popup()).toBeNull();

    socket.state.set(null);
    socket.liveRoomCode.set('AB12');
    service.present(invite('AB12'));
    await settle();
    expect(popup()).toBeNull();
  });

  it('closes an invite on screen once it stops making sense', async () => {
    const shown = async (code = 'AB12') => {
      service.present(invite(code));
      await settle();
      expect(popup()).withContext('invite shown').not.toBeNull();
    };

    // My own game starts.
    await shown();
    socket.state.set(roomState('ZZ99', 'in_progress', [player('host'), player('me')]));
    await settle();
    expect(popup()).withContext('game in progress').toBeNull();
    socket.state.set(null);

    // I get into that room some other way.
    await shown();
    socket.liveRoomCode.set('AB12');
    await settle();
    expect(popup()).withContext('live in that room').toBeNull();
    socket.liveRoomCode.set(null);

    await shown();
    await router.navigateByUrl('/room/AB12');
    await settle();
    expect(popup()).withContext('on that room page').toBeNull();
    await router.navigateByUrl('/lobby');

    // Signed in elsewhere, or signed out.
    await shown();
    socket.sessionConflict.set(true);
    await settle();
    expect(popup()).withContext('session conflict').toBeNull();
    socket.sessionConflict.set(false);

    await shown();
    socket.sessionKicked.set(true);
    await settle();
    expect(popup()).withContext('signed out').toBeNull();
    socket.sessionKicked.set(false);

    // Once closed, it stays closed and the next invite still shows.
    await shown('CD34');
    expect(popupText()).toContain('room CD34');
  });

  it('closes the invite on screen when a later one arrives that would not be shown', async () => {
    service.present(invite('AB12', 'Maya'));
    await settle();
    expect(popup()).not.toBeNull();
    // Now waiting in CD34's setup: an invite to CD34 is pointless, and so is any other.
    socket.state.set(roomState('CD34', 'setup', [player('host'), player('me')]));
    service.present(invite('CD34', 'Lena'));
    await settle();
    expect(popup()).toBeNull();
  });

  it('opens the join link on Join, and stays put on Not now', async () => {
    service.present(invite('AB12'));
    button('.js-cancel')!.click();
    await sleep(0);
    expect(popup()).toBeNull();
    expect(router.url).toBe('/lobby');

    service.present(invite('AB12'));
    button('.js-invite-join')!.click();
    await sleep(0);
    expect(popup()).toBeNull();
    expect(router.url).toBe('/join/AB12');
  });

  it('closes on Escape, as Not now', async () => {
    service.present(invite('AB12'));
    await settle();
    popup()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true } as KeyboardEventInit));
    await sleep(0);
    expect(popup()).toBeNull();
    expect(router.url).toBe('/lobby');
  });

  it('only accepts a well-formed invite', () => {
    expect(parseInvite({ roomCode: 'ab12', fromName: ' Maya ', expiresAt: 5 })).toEqual({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5 });
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, serverNow: 2 })).toEqual({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, serverNow: 2 });
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, serverNow: 'x' })).toEqual({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5 });
    // The host's avatar comes along when well formed; anything else is dropped.
    const avatar = { emoji: '🦊', color: 'coral', photoUrl: null };
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, fromAvatar: avatar })?.fromAvatar).toEqual(avatar);
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, fromAvatar: { emoji: 7 } })?.fromAvatar).toBeUndefined();
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 5, fromAvatar: null })?.fromAvatar).toBeUndefined();
    expect(parseInvite(null)).toBeNull();
    expect(parseInvite({ roomCode: '../x', fromName: 'Maya', expiresAt: 5 })).toBeNull();
    expect(parseInvite({ roomCode: 'AB12', fromName: '  ', expiresAt: 5 })).toBeNull();
    expect(parseInvite({ roomCode: 'AB12', fromName: 'Maya', expiresAt: 'soon' })).toBeNull();
  });
});
