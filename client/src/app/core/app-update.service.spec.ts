import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, UnrecoverableStateEvent, VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { AppUpdateService, UPDATE_CHECK_INTERVAL_MS } from './app-update.service';
import { BROWSER_WINDOW } from './browser-window';
import { PartyStatus, PublicPartyState } from './models';
import { SocketService } from './socket.service';
import { FakeWindow, fakeWindow } from './testing/fake-window';
import { ToastService } from '../ui/toast.service';

const READY = { type: 'VERSION_READY', currentVersion: { hash: 'a' }, latestVersion: { hash: 'b' } } as VersionEvent;

describe('AppUpdateService', () => {
  let versionUpdates: Subject<VersionEvent>;
  let unrecoverable: Subject<UnrecoverableStateEvent>;
  let checkForUpdate: jasmine.Spy;
  let state: WritableSignal<PublicPartyState | null>;
  let fake: FakeWindow;
  let toasts: ToastService;
  let now: number;

  function setup(isEnabled = true): AppUpdateService {
    versionUpdates = new Subject();
    unrecoverable = new Subject();
    checkForUpdate = jasmine.createSpy('checkForUpdate').and.resolveTo(false);
    state = signal<PublicPartyState | null>(null);
    fake = fakeWindow();
    now = 1_000_000;
    spyOn(Date, 'now').and.callFake(() => now);
    TestBed.configureTestingModule({
      providers: [
        { provide: SwUpdate, useValue: { isEnabled, versionUpdates, unrecoverable, checkForUpdate } },
        { provide: SocketService, useValue: { state } },
        { provide: BROWSER_WINDOW, useValue: fake.win },
      ],
    });
    toasts = TestBed.inject(ToastService);
    const svc = TestBed.inject(AppUpdateService);
    TestBed.tick();
    return svc;
  }

  const titles = () => toasts.visible().map((t) => t.title);
  const setStatus = (status: PartyStatus) => {
    state.set({ status } as PublicPartyState);
    TestBed.tick();
  };

  it('offers a Reload once a new version is ready, and never reloads by itself', () => {
    const svc = setup();
    versionUpdates.next({ type: 'VERSION_DETECTED', version: { hash: 'b' } } as VersionEvent);
    TestBed.tick();
    expect(titles()).toEqual([]);

    versionUpdates.next(READY);
    TestBed.tick();
    expect(svc.updateReady()).toBeTrue();
    expect(titles()).toEqual(['New version available']);
    expect(fake.reload).not.toHaveBeenCalled();

    toasts.runAction(toasts.visible()[0]);
    expect(fake.reload).toHaveBeenCalledTimes(1);
  });

  it('waits for the game in progress and its results before showing it', () => {
    setup();
    setStatus('in_progress');
    versionUpdates.next(READY);
    TestBed.tick();
    expect(titles()).toEqual([]);

    // The results stay clear too: it waits for the next round's setup (or the lobby).
    setStatus('finished');
    expect(titles()).toEqual([]);
    setStatus('setup');
    expect(titles()).toEqual(['New version available']);
  });

  it('takes the toast away when a game starts, and brings it back after the results', () => {
    setup();
    versionUpdates.next(READY);
    TestBed.tick();
    setStatus('in_progress');
    expect(titles()).toEqual([]);
    setStatus('finished');
    expect(titles()).toEqual([]);
    state.set(null);
    TestBed.tick();
    expect(titles()).toEqual(['New version available']);
  });

  it('offers a Reload when the cached app is broken', () => {
    setup();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'gone' });
    TestBed.tick();
    expect(titles()).toEqual(['New version available']);
  });

  it('looks for a new version on return to the app, at most every 15 minutes', () => {
    setup();
    fake.setVisibility('hidden');
    fake.setVisibility('visible');
    expect(checkForUpdate).not.toHaveBeenCalled();

    now += UPDATE_CHECK_INTERVAL_MS + 1;
    fake.setVisibility('hidden');
    expect(checkForUpdate).not.toHaveBeenCalled();
    fake.setVisibility('visible');
    expect(checkForUpdate).toHaveBeenCalledTimes(1);

    fake.setVisibility('hidden');
    fake.setVisibility('visible');
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a service worker (dev server, old browsers)', () => {
    setup(false);
    versionUpdates.next(READY);
    TestBed.tick();
    expect(titles()).toEqual([]);
    now += UPDATE_CHECK_INTERVAL_MS + 1;
    fake.setVisibility('visible');
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});
