import { setGameRecorder, setSeatAvatarSource } from '../../../shared/src/game/game.engine';
import { setDailySecretSource } from '../../../shared/src/bot/bot.service';
import { recordResult, seatAvatar } from '../profile/game.result';
import { dailySecret } from '../daily/daily.secret';

/**
 * Plugs the server's stores into the shared engine and bots (shared/src),
 * which can't import them: results go to the user store, seats show their
 * avatars, and the daily bots' boards mix in the server's secret.
 *
 * Imported for this side effect by the re-exports every server module reaches
 * the engine through (game.engine, bot.service, bot.inprocess), so no server
 * path runs the engine without it.
 */
setGameRecorder(recordResult);
setSeatAvatarSource(seatAvatar);
setDailySecretSource(() => dailySecret());
