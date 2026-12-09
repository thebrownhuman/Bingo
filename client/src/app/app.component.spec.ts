import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { Component } from '@angular/core';
import { AppComponent } from './app.component';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';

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

  it('leaves the room and explains a removal after the host ended the game', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    await router.navigateByUrl('/room/7K4P');
    socket.removed.set({ roomCode: '7K4P', reason: 'ended', hostName: 'Maya', message: '' } as never);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(router.url).toBe('/lobby');
    expect(overlayText()).toContain('The game in 7K4P ended');
    expect(overlayText()).toContain('Maya ended it');
    expect(overlayButtons().map((b) => b.textContent?.trim())).toEqual(['Not now', 'Rejoin 7K4P']);
  });

  it('rejoins the room from the removal dialog and acknowledges it', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    socket.removed.set({ roomCode: '7K4P', reason: 'ended', hostName: 'Maya', message: '' } as never);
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
    socket.removed.set({ roomCode: '7K4P', reason: 'kicked', hostName: 'Maya', message: '' } as never);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(overlayText()).toContain('Maya removed you from room 7K4P.');
    expect(overlayButtons().map((b) => b.textContent?.trim())).toEqual(['OK']);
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
});
