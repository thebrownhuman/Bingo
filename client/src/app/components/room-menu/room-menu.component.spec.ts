import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { PartyStatus } from '../../core/models';
import { PushAlertsService } from '../../core/push-alerts.service';
import { FakeWindow, fakeWindow } from '../../core/testing/fake-window';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { RoomMenuComponent } from './room-menu.component';

@Component({
  imports: [RoomMenuComponent],
  template: `<app-room-menu [phase]="phase()" [isHost]="isHost()" [hasQuit]="hasQuit()" [canAddBot]="canAddBot()" [tvScreens]="tvScreens()" [offline]="offline()"
    (showOnTv)="events.push('tv')" (invite)="events.push('invite')" (addBot)="events.push('bot')" (removePlayer)="events.push('remove')" (endGame)="events.push('end')"
    (makeHost)="events.push('makeHost')" (closeParty)="events.push('close')"
    (quit)="events.push('quit')" (leave)="events.push('leave')" />`,
})
class Host {
  readonly phase = signal<PartyStatus>('setup');
  readonly isHost = signal(false);
  readonly hasQuit = signal(false);
  readonly canAddBot = signal(false);
  readonly tvScreens = signal(0);
  readonly offline = signal(false);
  readonly events: string[] = [];
}

describe('RoomMenuComponent', () => {
  let fixture: ComponentFixture<Host>;
  /** No `navigator.vibrate` or `speechSynthesis` unless a test gives them, so Vibration and Voice stay hidden. */
  let browser: FakeWindow;

  beforeEach(() => {
    browser = fakeWindow();
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useFactory: () => browser.win }] });
  });

  function open(phase: PartyStatus, isHost = false, hasQuit = false, canAddBot = false, offline = false): HTMLButtonElement[] {
    fixture = TestBed.createComponent(Host);
    fixture.componentInstance.offline.set(offline);
    fixture.componentInstance.canAddBot.set(canAddBot);
    fixture.componentInstance.phase.set(phase);
    fixture.componentInstance.isHost.set(isHost);
    fixture.componentInstance.hasQuit.set(hasQuit);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .menu__item'));
  }

  /** Opens the menu again (picking an item closes it) and picks by label. */
  function pick(label: string): void {
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .menu__item'));
    items.find((b) => b.textContent?.includes(label))!.click();
    fixture.detectChanges();
  }

  const labels = (items: HTMLButtonElement[]) => items.map((b) => b.textContent?.replace(/\s+/g, ' ').trim());

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  it('gives only the host Show on TV, and marks the menu button while a TV shows the room', () => {
    expect(labels(open('setup'))).not.toContain('Show on TV…');
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
    const items = open('setup', true);
    expect(fixture.nativeElement.querySelector('.js-tv-chip')).toBeNull();
    items.find((b) => b.textContent?.includes('Show on TV…'))!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.events).toEqual(['tv']);
    fixture.componentInstance.tvScreens.set(2);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.js-tv-chip')).not.toBeNull();
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    expect(document.querySelector('.cdk-overlay-container .js-menu-tv')!.textContent).toContain('On TV (2)…');
  });

  it('offers the invite and Leave party during setup', () => {
    const items = open('setup');
    expect(labels(items)).toEqual(['How to play', 'Show QR code', 'Sounds', 'Dark mode', 'Leave party']);
    items[1].click();
    fixture.detectChanges();
    pick('Leave party');
    expect(fixture.componentInstance.events).toEqual(['invite', 'leave']);
  });

  it('gives the host Remove a player and End game mid-game', () => {
    const items = open('in_progress', true);
    expect(labels(items)).toEqual([
      'How to play', 'Sounds', 'Dark mode', 'Remove a player…', 'Show on TV…', 'Make someone else host…', 'End game for everyone', 'Close party', 'Quit this game',
    ]);
    items[3].click();
    fixture.detectChanges();
    pick('End game');
    pick('Quit');
    expect(fixture.componentInstance.events).toEqual(['remove', 'end', 'quit']);
  });

  it('gives the host Remove a player during setup, without End game', () => {
    const items = open('setup', true);
    expect(labels(items)).toEqual([
      'How to play', 'Show QR code', 'Sounds', 'Dark mode', 'Remove a player…', 'Show on TV…', 'Make someone else host…', 'Close party', 'Leave party',
    ]);
    items[4].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.events).toEqual(['remove']);
  });

  it('gives the host Add a bot when a seat is free in setup', () => {
    const items = open('setup', true, false, true);
    expect(labels(items)).toEqual([
      'How to play', 'Show QR code', 'Sounds', 'Dark mode', 'Add a bot…', 'Remove a player…', 'Show on TV…', 'Make someone else host…', 'Close party', 'Leave party',
    ]);
    items[4].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.events).toEqual(['bot']);
  });

  it('hides host tools from guests and Quit from players who already quit', () => {
    expect(labels(open('in_progress', false, true))).toEqual(['How to play', 'Sounds', 'Dark mode']);
  });

  it('keeps only Make host and Close party for the host once the game is over', () => {
    expect(labels(open('finished', true))).toEqual([
      'How to play', 'Leaderboard', 'Your profile', 'Sounds', 'Dark mode', 'Show on TV…', 'Make someone else host…', 'Close party', 'Leave party',
    ]);
  });

  it('offline, keeps out what needs the server: leaderboard, profile, TV and handing over host', () => {
    expect(labels(open('finished', true, false, false, true))).toEqual(['How to play', 'Sounds', 'Dark mode', 'Close party', 'Leave party']);
  });

  it('offline, never asks the server for push keys', () => {
    const load = spyOn(TestBed.inject(PushAlertsService), 'load').and.resolveTo();
    open('setup', true, false, false, true);
    expect(load).not.toHaveBeenCalled();
    fixture.destroy();
    open('setup', true);
    expect(load).toHaveBeenCalled();
  });

  it('emits Make host and Close party for the host', () => {
    open('setup', true).find((b) => b.textContent?.includes('Make someone else host'))!.click();
    fixture.detectChanges();
    pick('Close party');
    expect(fixture.componentInstance.events).toEqual(['makeHost', 'close']);
  });

  it('offers the leaderboard only once the game is over, and opens it', () => {
    expect(labels(open('in_progress'))).not.toContain('Leaderboard');
    fixture.destroy();
    expect(labels(open('setup'))).not.toContain('Leaderboard');
    fixture.destroy();
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    const items = open('finished');
    items.find((b) => b.classList.contains('js-menu-leaderboard'))!.click();
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/leaderboard']);
  });

  it('offers your profile once the game is over, and opens it', () => {
    expect(labels(open('in_progress'))).not.toContain('Your profile');
    fixture.destroy();
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    const items = open('finished');
    items.find((b) => b.classList.contains('js-menu-profile'))!.click();
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/profile', 'me']);
  });

  it('never offers the leaderboard to a guest, whose pass ends if they leave the room', () => {
    TestBed.inject(AuthService).current.set({
      token: 'g',
      user: { userId: 'guest-1', username: '', displayName: 'Visitor', role: 'player', guest: true, roomCode: 'AB12' },
    });
    const guestItems = labels(open('finished'));
    expect(guestItems).not.toContain('Leaderboard');
    expect(guestItems).not.toContain('Your profile');
    TestBed.inject(AuthService).current.set(null);
  });

  it('reports its close so the closing tap cannot land on the board below', () => {
    const guard = TestBed.inject(OverlayCloseGuard);
    const tap = () => new MouseEvent('click', { detail: 1 });
    const items = open('in_progress');
    expect(guard.isGhostClick(tap())).toBeFalse();
    items.find((b) => b.textContent?.includes('Quit'))!.click();
    fixture.detectChanges();
    expect(document.querySelector('.cdk-overlay-container .menu')).toBeNull();
    expect(guard.isGhostClick(tap())).toBeTrue();
  });

  it('shows sound and theme as checkable items', () => {
    const items = open('in_progress');
    expect(items[1].getAttribute('role')).toBe('menuitemcheckbox');
    expect(items[2].getAttribute('role')).toBe('menuitemcheckbox');
  });

  it('adds Vibration next to Sounds where the phone can vibrate, on by default', () => {
    browser = fakeWindow({ vibrate: () => true });
    const items = open('setup');
    expect(labels(items)).toEqual(['How to play', 'Show QR code', 'Sounds', 'Vibration', 'Dark mode', 'Leave party']);
    expect(items[3].getAttribute('role')).toBe('menuitemcheckbox');
    expect(items[3].getAttribute('aria-checked')).toBe('true');
  });

  it('turns vibration off and on, and remembers the choice', () => {
    browser = fakeWindow({ vibrate: () => true });
    open('in_progress');
    const vibration = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .menu__item'))
        .find((b) => b.textContent?.includes('Vibration'))!;
    vibration().click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-vibrate')).toBe('0');
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    expect(vibration().getAttribute('aria-checked')).toBe('false');
    vibration().click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-vibrate')).toBe('1');
  });

  it('keeps Vibration out of the menu where the browser cannot vibrate (iPhone)', () => {
    expect(labels(open('setup'))).not.toContain('Vibration');
  });

  it('adds Voice after Sounds where the browser can speak, off by default', () => {
    browser = fakeWindow({ speech: {}, vibrate: () => true });
    const items = open('setup');
    expect(labels(items)).toEqual(['How to play', 'Show QR code', 'Sounds', 'Voice', 'Vibration', 'Dark mode', 'Leave party']);
    expect(items[3].getAttribute('role')).toBe('menuitemcheckbox');
    expect(items[3].getAttribute('aria-checked')).toBe('false');
  });

  it('turns the voice on and off, and remembers the choice', () => {
    browser = fakeWindow({ speech: {} });
    open('in_progress');
    const voice = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .menu__item'))
        .find((b) => b.textContent?.includes('Voice'))!;
    voice().click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-voice')).toBe('1');
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    expect(voice().getAttribute('aria-checked')).toBe('true');
    voice().click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-voice')).toBe('0');
  });

  it('offers Effects as Full / Reduced / Off, and remembers the choice', () => {
    open('in_progress');
    const seg = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-overlay-container .fx:not(.js-lang-group) .fx__b'));
    expect(seg().map((b) => b.textContent?.trim())).toEqual(['Full', 'Reduced', 'Off']);
    expect(seg().map((b) => b.getAttribute('role'))).toEqual(['menuitemradio', 'menuitemradio', 'menuitemradio']);
    expect(seg()[0].getAttribute('aria-checked')).toBe('true');
    seg()[1].click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-effects')).toBe('reduced');
    fixture.nativeElement.querySelector('[aria-label="Room menu"]').click();
    fixture.detectChanges();
    expect(seg()[1].getAttribute('aria-checked')).toBe('true');
    seg()[2].click();
    fixture.detectChanges();
    expect(browser.store.get('bingo-party-effects')).toBe('off');
  });

  it('starts Effects on Reduced when the system asks for reduced motion', () => {
    browser = fakeWindow({ reducedMotion: true });
    open('setup');
    const checked = document.querySelector('.cdk-overlay-container .fx__b[aria-checked="true"]');
    expect(checked?.textContent?.trim()).toBe('Reduced');
  });

  it('keeps Voice out of the menu where the browser cannot speak', () => {
    expect(labels(open('setup'))).not.toContain('Voice');
  });
});
