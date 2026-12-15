import { gameEngine, MAX_PLAYERS } from '../game/game.engine';
import type { PartyState, Role } from '../types';
import type { GameNight, GameNightSettings } from './gamenight.types';

/**
 * The `party:settings` patches that turn a fresh room into the saved game
 * night. Teams go on their own (the engine takes a teams change alone), the
 * rest in one patch. While Speed is on the turn limit and bot pace are the
 * room's to set (10 s, fast), so they are not sent.
 */
export function roomPatchesFor(settings: GameNightSettings): Record<string, unknown>[] {
  const main: Record<string, unknown> = {
    hints: settings.hints,
    boardSize: settings.boardSize,
    speed: settings.speed,
    blind: settings.blind,
    series: settings.series,
  };
  if (!settings.speed) {
    main['turnSeconds'] = settings.turnSeconds;
    main['botSpeed'] = settings.botSpeed;
  }
  return settings.teams ? [main, { teams: 'on' }] : [main];
}

/**
 * Creates the room for a game night: hosted by the night's host, in setup,
 * with the saved settings. If any setting is refused the room is closed
 * again and the error goes up, so no half-made room is left behind.
 */
export function createGameNightRoom(host: { userId: string; displayName: string; role: Role }, night: GameNight): PartyState {
  const party = gameEngine.createParty(host.userId, host.displayName, host.role, MAX_PLAYERS);
  try {
    for (const patch of roomPatchesFor(night.settings)) gameEngine.updateSettings(party.roomCode, host.userId, patch);
  } catch (err) {
    gameEngine.closeParty(party);
    throw err;
  }
  return party;
}
