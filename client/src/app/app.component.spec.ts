import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { Component } from '@angular/core';
import { AppComponent } from './app.component';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';
import { FlashService } from './core/flash.service';
import { GUEST_PASS_ENDED_MESSAGE } from './core/socket-utils';
import { GUEST_HOST_CLOSED_MESSAGE } from './core/party-closed';
import { ToastService } from './ui/toast.service';

@Component({ template: '' })
class BlankComponent {}

/** Dialogs render in the CDK overlay container, outside the fixture. */
function overlayText(): string {
  return document.querySelector('.cdk-overlay-container')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function overlayButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .dialog__actions button'));
}

describe('AppComponent', () => {
  let socket: SocketService;
  let router: Router;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([
          { path: 'lobby', component: BlankComponent },
          { path: 'room/:code', component: BlankComponent },
          { path: 'change-password', component: BlankComponent },
          { path: 'join/:code', component: BlankComponent },
          { path: 'login', component: BlankComponent },
        ]),
        provideHttpClient(),
      ],
    }).compileComponents();
    socket = TestBed.inject(SocketService);
    router = TestBed.inject(Router);
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('shows an invite from a host who invited everyone online', async () => {
    TestBed.inject(AuthService).current.set({ token: 't', user: { userId: 'me', username: 'ben', displayName: 'Ben', role: 'player' } });
    const fixture = TestBed.createComponent(AppComponent);
    await router.navigateByUrl('/lobby');
    socket.invite.set({ roomCode: 'AB12', fromName: 'Maya', expiresAt: Date.now() + 60_000 });
    fixture.detectChanges();
    for (let i = 0; i < 100 && !overlayText(); i++) await new Promise((r) => setTimeout(r, 10));

    expect(overlayText()).toContain('Maya invites you to join room AB12.');
    expect(overlayButtons().map((b) => b.textContent?.trim())).toEqual(['Not now', 'Join']);
    overlayButtons()[0].click();
  });

  it('leaves the room and explains a removal after the host ended the game', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    await router.navigateByUrl('/room/7K4P');
    socket.removed.set({ roomCode: '7K4P', reason: 'ended', hostName: 'Maya' } as never);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(router.url).toBe('/lobby');
    expect(overlayText()).toContain('The game in 7K4P ended');
    expect(overlayText()).toContain('Maya ended it');
    expect(overlayButtons().map((b) => b.textContent?.trim())).toEqual(['Not now', 'Rejoin 7K4P']);
  });

  it('rejoins the room from the removal dialog and acknowledges it', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    socket.removed.set({ roomCode: '7K4P', reason: 'ended', hostName: 'Maya' } as never);
    fixture.detectChanges();
    await fixture.whenStable();

    overlayButtons()[1].click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(socket.removed()).toBeNull();
    expect(router.url).toBe('/room/7K4P');
  });

  it('offers no rejoin after a kick', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    socket.removed.set({ roomCode: '7K4P', reason: 'kicked', hostName: 'Maya' } as never);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(overlayText()).toContain('Maya removed you from room 7K4P.');
    expect(overlayButtons().map((b) => b.textContent?.trim())).toEqual(['OK']);
  });

  it('sends account players to the lobby with a toast, no dialog, when the host closed the party', async () => {
    const toasts = TestBed.inject(ToastService);
    // A real toast keeps a timer running, so the app would never settle.
    const info = spyOn(toasts, 'info').and.returnValue(1);
    const fixture = TestBed.createComponent(AppComponent);
    await router.navigateByUrl('/room/7K4P');
    socket.removed.set({ roomCode: '7K4P', reason: 'hostClosed', hostName: 'Ben' });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(router.url).toBe('/lobby');
    expect(overlayButtons().length).toBe(0);
    expect(info).toHaveBeenCalledWith('Ben closed the party.', jasmine.objectContaining({ icon: 'x' }));
    expect(socket.removed()).toBeNull();
  });

  it('goes to the change screen when the server wants a new password, staying signed in', async () => {
    const auth = TestBed.inject(AuthService);
    const mark = spyOn(auth, 'markPasswordChangeRequired');
    const logout = spyOn(auth, 'logout');
    const disconnect = spyOn(socket, 'disconnect').and.callThrough();
    const fixture = TestBed.createComponent(AppComponent);
    await router.navigateByUrl('/room/7K4P');
    socket.requirePasswordChange();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(router.url).toBe('/change-password');
    expect(mark).toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    expect(socket.passwordChangeRequired()).toBeFalse();
  });

  describe('as a guest', () => {
    let auth: AuthService;

    beforeEach(() => {
      auth = TestBed.inject(AuthService);
      auth.current.set({
        token: 't',
        user: { userId: 'guest-1', username: '', displayName: 'Visitor', role: 'player', guest: true, roomCode: '7K4P' },
      });
    });

    afterEach(() => auth.logout());

    it('ends the guest pass on a kick and explains it on the join screen, with no dialog', async () => {
      const fixture = TestBed.createComponent(AppComponent);
      await router.navigateByUrl('/room/7K4P');
      socket.removed.set({ roomCode: '7K4P', reason: 'kicked', hostName: 'Maya' } as never);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(router.url).toBe('/join/7K4P');
      expect(auth.current()).toBeNull();
      expect(overlayButtons().length).toBe(0);
      expect(TestBed.inject(FlashService).consume()).toBe('Maya removed you from room 7K4P.');
    });

    it('ends the guest pass with the closed screen message when the host closed the party', async () => {
      const fixture = TestBed.createComponent(AppComponent);
      await router.navigateByUrl('/room/7K4P');
      socket.removed.set({ roomCode: '7K4P', reason: 'hostClosed', hostName: 'Ben' });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(router.url).toBe('/join/7K4P');
      expect(auth.current()).toBeNull();
      expect(TestBed.inject(FlashService).consume()).toBe(GUEST_HOST_CLOSED_MESSAGE);
    });

    it('sends a refused guest pass back to the join screen with its own message', async () => {
      const fixture = TestBed.createComponent(AppComponent);
      await router.navigateByUrl('/room/7K4P');
      socket.rejectAuth();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(router.url).toBe('/join/7K4P');
      expect(auth.current()).toBeNull();
      expect(TestBed.inject(FlashService).consume()).toBe(GUEST_PASS_ENDED_MESSAGE);
    });
  });
});
