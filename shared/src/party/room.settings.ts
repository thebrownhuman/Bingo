/**
 * Per-room settings the host picks in setup: the turn limit, the practice
 * bots' pace, hints, the board size and Blind mode. The engine stores them on the party (`PartyState.settings`),
 * snapshots keep them, and every player sees them in `PublicPartyState`.
 * Defaults are exactly the behaviour before settings existed.
 */
import { boardSizeOf, isBoardSize } from '../game/board.util';
import { PATTERN_NAMES, isWinPattern, patternOf, storedPattern } from '../game/win.pattern';
import { isBlind } from './blind';
import {
  BOT_SPEEDS,
  BotSpeed,
  DEFAULT_ROOM_SETTINGS,
  HINTS_PER_GAME,
  HINTS_SETTINGS,
  HintsSetting,
  PartyState,
  RoomSettings,
  SPEED_TURN_SECONDS,
  TURN_SECONDS_OPTIONS,
  TurnSeconds,
  WinPattern,
} from '../types';

export const SETTINGS_HOST_ONLY_ERROR = 'Only the host can change room settings.';
export const SETTINGS_SETUP_ONLY_ERROR = 'Room settings are locked once the game starts.';
export const TURN_SECONDS_ERROR = 'Turn limit must be 15, 30, 60 or 90 seconds.';
export const BOT_SPEED_ERROR = 'Bot speed must be relaxed, normal or fast.';
export const HINTS_SETTING_ERROR = 'Hints must be off, 3 per game or unlimited.';
export const HINTS_LOCKED_ERROR = 'Hints are off in this room.';
export const BOARD_SIZE_ERROR = 'Board size must be 5x5 or 6x6.';
export const BLIND_SETTING_ERROR = 'Blind mode must be on or off.';
export const SPEED_ERROR = 'Speed must be on or off.';
export const SPEED_LOCKED_ERROR = 'The turn limit and bot speed are locked while Speed is on.';
export const PATTERN_ERROR = 'Pattern must be Classic, Four corners, X, Plus, Frame or Full house.';
export const SETTINGS_EMPTY_ERROR = 'Pick a turn limit, bot speed, hints, board size, Speed, Blind mode, pattern or series to change.';

/** The turn limit the server's base turn timeout (`timing.turnTimeoutMs`) stands for. */
export const BASE_TURN_SECONDS = 30;

/** Multiplies the bots' think delay. Normal keeps the product pace (0.8-2.5 s). */
export const BOT_SPEED_FACTOR: Readonly<Record<BotSpeed, number>> = {
  relaxed: 2,
  normal: 1,
  fast: 0.4,
};

/** Whether a Speed room: 10 s turns and fast bots. */
export function isSpeed(settings: Pick<RoomSettings, 'speed'> | null | undefined): boolean {
  return settings?.speed === true;
}

/** The turn limit in force: `SPEED_TURN_SECONDS` in a Speed room, otherwise the host's pick. */
export function turnSecondsOf(settings: Pick<RoomSettings, 'speed' | 'turnSeconds'>): number {
  return isSpeed(settings) ? SPEED_TURN_SECONDS : settings.turnSeconds;
}

/** The bot pace in force: fast in a Speed room, otherwise the host's pick. */
export function botSpeedOf(settings: Pick<RoomSettings, 'speed' | 'botSpeed'> | null | undefined): BotSpeed {
  return isSpeed(settings) ? 'fast' : (settings?.botSpeed ?? 'normal');
}

export function isTurnSeconds(value: unknown): value is TurnSeconds {
  return TURN_SECONDS_OPTIONS.includes(value as TurnSeconds);
}

export function isBotSpeed(value: unknown): value is BotSpeed {
  return BOT_SPEEDS.includes(value as BotSpeed);
}

export function isHintsSetting(value: unknown): value is HintsSetting {
  return HINTS_SETTINGS.includes(value as HintsSetting);
}

/**
 * The room's hints as play sees them: 'off' whenever a mode locked them (see
 * PartyState.hintsLocked). A daily room counts as locked even without the
 * flag, so one restored from a snapshot written before the flag existed
 * still has no hints.
 */
export function hintsSettingOf(party: Pick<PartyState, 'settings' | 'hintsLocked' | 'daily'>): HintsSetting {
  return party.hintsLocked === true || party.daily ? 'off' : party.settings.hints;
}

/** Hints a player may still take this game: null when unlimited, 0 when off or used up. */
export function hintsLeft(setting: HintsSetting, used: number): number | null {
  if (setting === 'unlimited') return null;
  if (setting === 'off') return 0;
  return Math.max(0, HINTS_PER_GAME - used);
}

export function defaultRoomSettings(): RoomSettings {
  return { ...DEFAULT_ROOM_SETTINGS };
}

/** The changes a host asked for. Like `Partial<RoomSettings>`, except `blind: false` turns Blind mode off and `pattern: 'classic'` goes back to Classic. */
export type SettingsPatch = Partial<Omit<RoomSettings, 'blind' | 'pattern'>> & { blind?: boolean; pattern?: WinPattern };

/** The changes a host asked for, if every value given is known. Throws `makeError(message)` otherwise. */
export function parseSettingsPatch(raw: unknown, makeError: (message: string) => Error): SettingsPatch {
  const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const patch: SettingsPatch = {};
  if (input['turnSeconds'] !== undefined) {
    if (!isTurnSeconds(input['turnSeconds'])) throw makeError(TURN_SECONDS_ERROR);
    patch.turnSeconds = input['turnSeconds'];
  }
  if (input['botSpeed'] !== undefined) {
    if (!isBotSpeed(input['botSpeed'])) throw makeError(BOT_SPEED_ERROR);
    patch.botSpeed = input['botSpeed'];
  }
  if (input['hints'] !== undefined) {
    if (!isHintsSetting(input['hints'])) throw makeError(HINTS_SETTING_ERROR);
    patch.hints = input['hints'];
  }
  if (input['boardSize'] !== undefined) {
    if (!isBoardSize(input['boardSize'])) throw makeError(BOARD_SIZE_ERROR);
    patch.boardSize = input['boardSize'];
  }
  if (input['speed'] !== undefined) {
    if (typeof input['speed'] !== 'boolean') throw makeError(SPEED_ERROR);
    // Off stays in the patch as `speed: undefined`, so applying it clears the flag.
    patch.speed = input['speed'] ? true : undefined;
  }
  if (input['blind'] !== undefined) {
    if (typeof input['blind'] !== 'boolean') throw makeError(BLIND_SETTING_ERROR);
    patch.blind = input['blind'];
  }
  if (input['pattern'] !== undefined) {
    if (!isWinPattern(input['pattern'])) throw makeError(PATTERN_ERROR);
    patch.pattern = input['pattern'];
  }
  if (Object.keys(patch).length === 0) throw makeError(SETTINGS_EMPTY_ERROR);
  return patch;
}

/**
 * Settings with a patch applied, in their stored form: a 5x5 board leaves
 * `boardSize` out, a room with Speed off leaves `speed` out, Blind mode off leaves `blind` out and Classic leaves `pattern` out.
 * Speed keeps `turnSeconds` and `botSpeed` as they were, so turning it off brings them back.
 */
export function applySettingsPatch(before: RoomSettings, patch: SettingsPatch): RoomSettings {
  const { boardSize, speed, blind, pattern, ...rest } = { ...before, ...patch };
  return {
    ...rest,
    ...(boardSizeOf({ boardSize }) === 6 ? { boardSize: 6 as const } : {}),
    ...(speed === true ? { speed: true as const } : {}),
    ...(blind === true ? { blind: true as const } : {}),
    ...storedPattern(patternOf({ pattern })),
  };
}

/**
 * Whether a patch (already parsed) is allowed on top of the current settings:
 * the turn limit and bot speed can't change while Speed is on (or is being
 * turned on in the same patch). Throws `makeError(SPEED_LOCKED_ERROR)` if not.
 */
export function assertSpeedLock(before: RoomSettings, patch: SettingsPatch, makeError: (message: string) => Error): void {
  const speedAfter = 'speed' in patch ? patch.speed === true : isSpeed(before);
  if (speedAfter && (patch.turnSeconds !== undefined || patch.botSpeed !== undefined)) throw makeError(SPEED_LOCKED_ERROR);
}

/** The turn window for a present player, scaled from the base timeout so tests that shorten it still work. */
export function turnTimeoutFor(settings: RoomSettings, baseTimeoutMs: number): number {
  const seconds = turnSecondsOf(settings);
  if (seconds === BASE_TURN_SECONDS) return baseTimeoutMs;
  return Math.round((baseTimeoutMs * seconds) / BASE_TURN_SECONDS);
}

const HINTS_LABEL: Readonly<Record<HintsSetting, string>> = { off: 'off', three: `${HINTS_PER_GAME} per game`, unlimited: 'unlimited' };

/**
 * "Alex set the turn limit to 15 seconds and bot speed to fast." `extra` adds other changes ("the series to best of 3").
 * Speed and Blind mode are switches: "Alex turned Speed on.", "Ann set the board to 6x6 and turned Blind on.",
 * "Ava turned Speed on and turned Blind on."
 */
export function describeSettingsChange(hostName: string, before: RoomSettings, after: RoomSettings, extra: string[] = []): string | null {
  const parts: string[] = [];
  if (before.turnSeconds !== after.turnSeconds) parts.push(`the turn limit to ${after.turnSeconds} seconds`);
  if (before.botSpeed !== after.botSpeed) parts.push(`bot speed to ${after.botSpeed}`);
  if (before.hints !== after.hints) parts.push(`hints to ${HINTS_LABEL[after.hints]}`);
  const size = boardSizeOf(after);
  if (boardSizeOf(before) !== size) parts.push(`the board to ${size}x${size}`);
  if (patternOf(before) !== patternOf(after)) parts.push(`the pattern to ${PATTERN_NAMES[patternOf(after)]}`);
  parts.push(...extra);
  const switches: string[] = [];
  if (isSpeed(before) !== isSpeed(after)) switches.push(`turned Speed ${isSpeed(after) ? 'on' : 'off'}`);
  if (isBlind(before) !== isBlind(after)) switches.push(`turned Blind ${isBlind(after) ? 'on' : 'off'}`);
  if (parts.length === 0 && switches.length === 0) return null;
  const doing = [...(parts.length > 0 ? [`set ${parts.join(' and ')}`] : []), ...switches];
  return `${hostName} ${doing.join(' and ')}.`;
}
