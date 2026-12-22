import { ApplicationConfig, Injector, inject, isDevMode, provideAppInitializer, provideZoneChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideServiceWorker } from '@angular/service-worker';

import { routes } from './app.routes';
import { sessionRevokedInterceptor } from './core/session-revoked.interceptor';
import { InstallPromptService } from './core/install-prompt.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideHttpClient(withInterceptors([sessionRevokedInterceptor])),
    // Offline app shell + update toast. Production builds only (angular.json
    // "serviceWorker"); `ng serve` and tests run without it. public/sw.js is
    // Angular's ngsw-worker.js plus one rule for when the server is down.
    provideServiceWorker('sw.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:5000',
    }),
    // Phone features. The install prompt starts with the app, since the
    // browser's install event can come early; the update toast, game
    // effects (wake lock, vibration, join chime) and the voice, which must
    // hear the first tap anywhere to unlock iPhone speech, load in their own chunk.
    provideAppInitializer(() => {
      inject(InstallPromptService);
      const injector = inject(Injector);
      void import('./core/phone-effects').then((m) => m.startPhoneEffects(injector));
    }),
  ],
};
