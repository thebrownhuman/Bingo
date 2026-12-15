import { isBoardSize } from '../game/board.util';
import {
  BLIND_SETTING_ERROR,
  BOARD_SIZE_ERROR,
  BOT_SPEED_ERROR,
  HINTS_SETTING_ERROR,
  SPEED_ERROR,
  TURN_SECONDS_ERROR,
  isBotSpeed,
  isHintsSetting,
  isTurnSeconds,
} from '../party/room.settings';
import { SERIES_SETTING_ERROR, isSeriesSetting } from '../party/series';
import { TEAMS_SETTING_ERROR } from '../../../shared/src/party/teams';
import {
  DEFAULT_GAME_NIGHT_SETTINGS,
  GameNightError,
  GameNightSettings,
  MAX_INVITEES,
  MAX_LEAD_MS,
  MIN_LEAD_MS,
  TITLE_MAX,
} from './gamenight.types';

export const TITLE_ERROR = `The title can be up to ${TITLE_MAX} characters.`;
export const START_FORMAT_ERROR = 'Pick a start date and time.';
export const START_TOO_SOON_ERROR = 'Pick a start at least 15 minutes from now.';
export const START_TOO_FAR_ERROR = 'Pick a start within the next 30 days.';
export const INVITEES_FORMAT_ERROR = 'Invite people from your friends list.';
export const INVITEES_EMPTY_ERROR = 'Invite at least one person.';
export const INVITEES_TOO_MANY_ERROR = `You can invite up to ${MAX_INVITEES} people.`;
export const SETTINGS_FORMAT_ERROR = 'The room settings are not valid.';

function bad(message: string): GameNightError {
  return new GameNightError(400, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The title, trimmed and with control characters and runs of spaces removed. */
export function parseTitle(raw: unknown): string {
  if (typeof raw !== 'string') throw bad(TITLE_ERROR);
  // eslint-disable-next-line no-control-regex
  const title = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if ([...title].length > TITLE_MAX) throw bad(TITLE_ERROR);
  return title;
}

/** The start time (epoch ms), if it is a whole number of ms between 15 minutes and 30 days after `now`. */
export function parseStart(raw: unknown, now: number): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) throw bad(START_FORMAT_ERROR);
  if (raw < now + MIN_LEAD_MS) throw bad(START_TOO_SOON_ERROR);
  if (raw > now + MAX_LEAD_MS) throw bad(START_TOO_FAR_ERROR);
  return raw;
}

/**
 * The room settings: anything left out keeps `base` (the defaults when
 * scheduling, the saved ones when editing). Every value is checked the way
 * the room checks it, with the room's own error messages.
 */
export function parseGameNightSettings(raw: unknown, base: GameNightSettings = DEFAULT_GAME_NIGHT_SETTINGS): GameNightSettings {
  if (raw === undefined) return { ...base };
  if (!isRecord(raw)) throw bad(SETTINGS_FORMAT_ERROR);
  const out: GameNightSettings = { ...base };
  if (raw['boardSize'] !== undefined) {
    if (!isBoardSize(raw['boardSize'])) throw bad(BOARD_SIZE_ERROR);
    out.boardSize = raw['boardSize'];
  }
  if (raw['speed'] !== undefined) {
    if (typeof raw['speed'] !== 'boolean') throw bad(SPEED_ERROR);
    out.speed = raw['speed'];
  }
  if (raw['blind'] !== undefined) {
    if (typeof raw['blind'] !== 'boolean') throw bad(BLIND_SETTING_ERROR);
    out.blind = raw['blind'];
  }
  if (raw['teams'] !== undefined) {
    if (typeof raw['teams'] !== 'boolean') throw bad(TEAMS_SETTING_ERROR);
    out.teams = raw['teams'];
  }
  if (raw['series'] !== undefined) {
    if (!isSeriesSetting(raw['series'])) throw bad(SERIES_SETTING_ERROR);
    out.series = raw['series'];
  }
  if (raw['turnSeconds'] !== undefined) {
    if (!isTurnSeconds(raw['turnSeconds'])) throw bad(TURN_SECONDS_ERROR);
    out.turnSeconds = raw['turnSeconds'];
  }
  if (raw['botSpeed'] !== undefined) {
    if (!isBotSpeed(raw['botSpeed'])) throw bad(BOT_SPEED_ERROR);
    out.botSpeed = raw['botSpeed'];
  }
  if (raw['hints'] !== undefined) {
    if (!isHintsSetting(raw['hints'])) throw bad(HINTS_SETTING_ERROR);
    out.hints = raw['hints'];
  }
  return out;
}

/** The account ids to invite: 1 to 20 distinct strings. Whether they are people the host knows is checked by the service. */
export function parseInviteeIds(raw: unknown, hostId: string): string[] {
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 100)) throw bad(INVITEES_FORMAT_ERROR);
  const ids = [...new Set(raw as string[])].filter((id) => id !== hostId);
  if (ids.length === 0) throw bad(INVITEES_EMPTY_ERROR);
  if (ids.length > MAX_INVITEES) throw bad(INVITEES_TOO_MANY_ERROR);
  return ids;
}

export { isRecord };
