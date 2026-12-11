import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { appConfig } from './app.config';
import { AppUpdateService } from './core/app-update.service';
import { BROWSER_WINDOW } from './core/browser-window';
import { GameEffectsService } from './core/game-effects.service';
import { fakeWindow } from './core/testing/fake-window';
import { VoiceService } from './core/voice.service';

describe('appConfig', () => {
  it('starts the voice at bootstrap, so the first tap anywhere unlocks iPhone speech', async () => {
    const browser = fakeWindow({ speech: {} });
    let created = 0;
    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        { provide: BROWSER_WINDOW, useValue: browser.win },
        // Started alongside, but not under test here (they need the service worker and a socket).
        { provide: AppUpdateService, useValue: {} },
        { provide: GameEffectsService, useValue: {} },
        {
          provide: VoiceService,
          useFactory: () => {
            created++;
            return new VoiceService();
          },
        },
      ],
    });

    // Creating the test injector runs the app initializers; the phone
    // features then load from their own chunk.
    const router = TestBed.inject(Router);
    for (let i = 0; i < 50 && created === 0; i++) await new Promise((r) => setTimeout(r, 10));

    expect(created).withContext('VoiceService made at bootstrap').toBe(1);
    expect(router.navigated).withContext('before any route, let alone a room').toBeFalse();
    expect(browser.speech!.spoken).toEqual([]);

    // A tap on the sign-in page or in the lobby is the one that unlocks speech.
    browser.win.document.dispatchEvent(new Event('click'));
    expect(browser.speech!.spoken.length).toBe(1);
    expect(browser.speech!.spoken[0].volume).withContext('silent').toBe(0);
  });
});
