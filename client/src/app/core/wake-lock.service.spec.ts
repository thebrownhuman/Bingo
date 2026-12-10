import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { FakeWindow, fakeWindow, flushPromises } from './testing/fake-window';
import { WakeLockService } from './wake-lock.service';

class FakeSentinel extends EventTarget {
  released = false;
  readonly release = jasmine.createSpy('release').and.callFake(async () => this.browserRelease());
  /** What the browser does when the page is hidden: drop the lock and say so. */
  browserRelease(): void {
    if (this.released) return;
    this.released = true;
    this.dispatchEvent(new Event('release'));
  }
}

describe('WakeLockService', () => {
  let sentinels: FakeSentinel[];
  let request: jasmine.Spy;
  let fake: FakeWindow;

  function setup(withApi = true): WakeLockService {
    sentinels = [];
    request = jasmine.createSpy('request').and.callFake(async () => {
      const s = new FakeSentinel();
      sentinels.push(s);
      return s;
    });
    fake = fakeWindow(withApi ? { wakeLock: { request } } : {});
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: fake.win }] });
    return TestBed.inject(WakeLockService);
  }

  it('holds the screen on, then lets it sleep', async () => {
    const svc = setup();
    expect(svc.supported).toBeTrue();

    svc.hold(true);
    await flushPromises();
    expect(request).toHaveBeenCalledOnceWith('screen');
    expect(svc.active()).toBeTrue();

    svc.hold(false);
    expect(sentinels[0].release).toHaveBeenCalled();
    expect(svc.active()).toBeFalse();
  });

  it('asks again when the page comes back after the browser dropped the lock', async () => {
    const svc = setup();
    svc.hold(true);
    await flushPromises();

    fake.setVisibility('hidden');
    sentinels[0].browserRelease();
    expect(svc.active()).toBeFalse();

    fake.setVisibility('visible');
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(2);
    expect(svc.active()).toBeTrue();
  });

  it('does not ask again on visibility changes once the game is over', async () => {
    const svc = setup();
    svc.hold(true);
    await flushPromises();
    svc.hold(false);

    fake.setVisibility('hidden');
    fake.setVisibility('visible');
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('waits for the page to be visible before asking', async () => {
    const svc = setup();
    fake.setVisibility('hidden');
    svc.hold(true);
    await flushPromises();
    expect(request).not.toHaveBeenCalled();

    fake.setVisibility('visible');
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('releases a lock that arrives after the game ended', async () => {
    const svc = setup();
    svc.hold(true);
    svc.hold(false);
    await flushPromises();
    expect(sentinels[0].release).toHaveBeenCalled();
    expect(svc.active()).toBeFalse();
  });

  it('shrugs off a refusal (battery saver)', async () => {
    const svc = setup();
    request.and.rejectWith(new DOMException('no', 'NotAllowedError'));
    svc.hold(true);
    await flushPromises();
    expect(svc.active()).toBeFalse();
  });

  it('does nothing where the API is missing', async () => {
    const svc = setup(false);
    expect(svc.supported).toBeFalse();
    svc.hold(true);
    await flushPromises();
    expect(svc.active()).toBeFalse();
  });
});
