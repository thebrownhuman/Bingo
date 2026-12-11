import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { HapticsService } from './haptics.service';
import { FakeWindowOptions, fakeWindow } from './testing/fake-window';

describe('HapticsService', () => {
  const KEY = 'bingo-party-vibrate';

  function setup(options: FakeWindowOptions = {}) {
    const fake = fakeWindow(options);
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: fake.win }] });
    return { svc: TestBed.inject(HapticsService), fake };
  }

  it('vibrates for your turn and a win, on by default', () => {
    const vibrate = jasmine.createSpy('vibrate').and.returnValue(true);
    const { svc } = setup({ vibrate });
    expect(svc.supported).toBeTrue();
    expect(svc.enabled()).toBeTrue();

    svc.yourTurn();
    svc.win();
    expect(vibrate.calls.allArgs()).toEqual([[[80]], [[60, 70, 60, 70, 180]]]);
  });

  it('keeps the toggle in localStorage and stays quiet when off', () => {
    const vibrate = jasmine.createSpy('vibrate').and.returnValue(true);
    const { svc, fake } = setup({ vibrate });

    svc.toggle();
    expect(svc.enabled()).toBeFalse();
    expect(fake.store.get(KEY)).toBe('0');
    svc.yourTurn();
    svc.win();
    expect(vibrate).not.toHaveBeenCalled();

    svc.toggle();
    expect(fake.store.get(KEY)).toBe('1');
  });

  it('reads a saved "off"', () => {
    const { svc } = setup({ vibrate: () => true, storage: { [KEY]: '0' } });
    expect(svc.enabled()).toBeFalse();
  });

  it('is unsupported without navigator.vibrate (iPhone) and does nothing', () => {
    const { svc } = setup();
    expect(svc.supported).toBeFalse();
    expect(() => {
      svc.yourTurn();
      svc.win();
    }).not.toThrow();
  });

  it('never throws when the browser refuses', () => {
    const { svc } = setup({
      vibrate: () => {
        throw new Error('blocked');
      },
    });
    expect(() => svc.win()).not.toThrow();
  });
});
