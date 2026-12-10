import { Injector } from '@angular/core';
import { AppUpdateService } from './app-update.service';
import { GameEffectsService } from './game-effects.service';

/**
 * Starts the phone features that can wait for their own small chunk (see
 * app.config): the "new version" toast and the game effects (screen wake
 * lock, vibration, join chime). Neither is needed for the first paint.
 */
export function startPhoneEffects(injector: Injector): void {
  injector.get(AppUpdateService);
  injector.get(GameEffectsService);
}
