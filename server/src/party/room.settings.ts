/**
 * Per-room settings the host picks in setup: the turn limit and the practice
 * bots' pace. The engine stores them on the party (`PartyState.settings`),
 * snapshots keep them, and every player sees them in `PublicPartyState`.
 * Defaults are exactly the behaviour before settings existed.
 */
import {
  BOT_SPEEDS,
  BotSpeed,
  DEFAULT_ROOM_SETTINGS,
  RoomSettings,
  TURN_SECONDS_OPTIONS,
  TurnSeconds,
} from '../types';

export const SETTINGS_HOST_ONLY_ERROR = 'Only the host can change room settings.';
export const SETTINGS_SETUP_ONLY_ERROR = 'Room settings are locked once the game starts.';
export const TURN_SECONDS_ERROR = 'Turn limit must be 15, 30, 60 or 90 seconds.';
export const BOT_SPEED_ERROR = 'Bot speed must be relaxed, normal or fast.';
export const SETTINGS_EMPTY_ERROR = 'Pick a turn limit, bot speed or series to change.';

/** The turn limit the server's base turn timeout (`timing.turnTimeoutMs`) stands for. */
export const BASE_TURN_SECONDS = 30;

/** Multiplies the bots' think delay. Normal keeps the product pace (0.8-2.5 s). */
export const BOT_SPEED_FACTOR: Readonly<Record<BotSpeed, number>> = {
  relaxed: 2,
  normal: 1,
  fast: 0.4,
};

export function isTurnSeconds(value: unknown): value is TurnSeconds {
  return TURN_SECONDS_OPTIONS.includes(value as TurnSeconds);
}

export function isBotSpeed(value: unknown): value is BotSpeed {
  return BOT_SPEEDS.includes(value as BotSpeed);
}

export function defaultRoomSettings(): RoomSettings {
  return { ...DEFAULT_ROOM_SETTINGS };
}

/** The changes a host asked for, if every value given is known. Throws `makeError(message)` otherwise. */
export function parseSettingsPatch(raw: unknown, makeError: (message: string) => Error): Partial<RoomSettings> {
  const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const patch: Partial<RoomSettings> = {};
  if (input.turnSeconds !== undefined) {
    if (!isTurnSeconds(input.turnSeconds)) throw makeError(TURN_SECONDS_ERROR);
    patch.turnSeconds = input.turnSeconds;
  }
  if (input.botSpeed !== undefined) {
    if (!isBotSpeed(input.botSpeed)) throw makeError(BOT_SPEED_ERROR);
    patch.botSpeed = input.botSpeed;
  }
  if (patch.turnSeconds === undefined && patch.botSpeed === undefined) throw makeError(SETTINGS_EMPTY_ERROR);
  return patch;
}

/** The turn window for a present player, scaled from the base timeout so tests that shorten it still work. */
export function turnTimeoutFor(settings: RoomSettings, baseTimeoutMs: number): number {
  if (settings.turnSeconds === BASE_TURN_SECONDS) return baseTimeoutMs;
  return Math.round((baseTimeoutMs * settings.turnSeconds) / BASE_TURN_SECONDS);
}

/** "Alex set the turn limit to 15 seconds and bot speed to fast." `extra` adds other changes ("the series to best of 3"). */
export function describeSettingsChange(hostName: string, before: RoomSettings, after: RoomSettings, extra: string[] = []): string | null {
  const parts: string[] = [];
  if (before.turnSeconds !== after.turnSeconds) parts.push(`the turn limit to ${after.turnSeconds} seconds`);
  if (before.botSpeed !== after.botSpeed) parts.push(`bot speed to ${after.botSpeed}`);
  parts.push(...extra);
  if (parts.length === 0) return null;
  return `${hostName} set ${parts.join(' and ')}.`;
}
