import { randomUUID } from 'crypto';
import { BOT_LEVELS, BotLevel } from '../types';

/**
 * Practice bot seats. A bot's user id is `bot-<uuid>`: account ids are bare
 * UUIDs and guest ids start with `guest-`, so every layer can tell a bot
 * apart from the id alone, as a backstop to the `bot` field on a seat.
 */
export const BOT_ID_PREFIX = 'bot-';

export function newBotId(): string {
  return `${BOT_ID_PREFIX}${randomUUID()}`;
}

export function isBotId(userId: unknown): boolean {
  return typeof userId === 'string' && userId.startsWith(BOT_ID_PREFIX);
}

export function isBotLevel(value: unknown): value is BotLevel {
  return typeof value === 'string' && (BOT_LEVELS as readonly string[]).includes(value);
}

export const BOT_LEVEL_ERROR = 'Pick a bot level: easy, normal, hard or lethal.';
export const BOT_HOST_ONLY_ERROR = 'Only the host can add bots.';
export const BOT_SETUP_ONLY_ERROR = 'Bots can only be added before the game starts.';
export const BOT_ROOM_FULL_ERROR = 'The room is full.';
export const BOT_UNAVAILABLE_ERROR = 'Practice bots are not available right now.';
export const GUEST_BOT_ERROR = "Guests can't add bots.";
