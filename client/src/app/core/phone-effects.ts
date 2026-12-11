import { Injector } from '@angular/core';
import { AppUpdateService } from './app-update.service';
import { GameEffectsService } from './game-effects.service';
import { VoiceService } from './voice.service';

/**
 * Starts the phone features that can wait for their own small chunk (see
 * app.config): the "new version" toast, the game effects (screen wake lock,
 * vibration, join chime) and the voice. None is needed for the first paint.
 *
 * The voice starts here rather than with the game room so that it is
 * listening for the first tap anywhere in the app (signing in, the lobby):
 * iPhone Safari only speaks once speech was started inside a gesture, and
 * the tap that opens a room has already happened by the time the room exists.
 */
export function startPhoneEffects(injector: Injector): void {
  injector.get(AppUpdateService);
  injector.get(GameEffectsService);
  injector.get(VoiceService);
}
