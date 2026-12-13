import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { EFFECTS_KEY, EffectsSettingsService } from './effects-settings.service';
import { FakeWindow, fakeWindow } from './testing/fake-window';

describe('EffectsSettingsService', () => {
  function setup(browser: FakeWindow): EffectsSettingsService {
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: browser.win }] });
    return TestBed.inject(EffectsSettingsService);
  }

  it('starts on Full, with motion', () => {
    const fx = setup(fakeWindow());
    expect(fx.level()).toBe('full');
    expect(fx.on()).toBeTrue();
    expect(fx.motion()).toBeTrue();
  });

  it('starts on Reduced when the system asks for reduced motion: effects on, no motion', () => {
    const fx = setup(fakeWindow({ reducedMotion: true }));
    expect(fx.level()).toBe('reduced');
    expect(fx.on()).toBeTrue();
    expect(fx.motion()).toBeFalse();
  });

  it('keeps the choice in localStorage and reads it back', () => {
    const browser = fakeWindow({ reducedMotion: true });
    const fx = setup(browser);
    fx.setLevel('off');
    expect(browser.store.get(EFFECTS_KEY)).toBe('off');
    expect(fx.on()).toBeFalse();
    fx.setLevel('full');
    expect(browser.store.get(EFFECTS_KEY)).toBe('full');

    TestBed.resetTestingModule();
    // A stored choice wins over the system setting.
    expect(setup(browser).level()).toBe('full');
  });

  it('ignores a stored value it does not know', () => {
    expect(setup(fakeWindow({ storage: { [EFFECTS_KEY]: 'loud' } })).level()).toBe('full');
  });
});
