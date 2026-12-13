import { createHash, randomUUID } from 'crypto';
import { GUEST_ID_PREFIX } from '../../../shared/src/guest/guest.rules';

/**
 * Guest identity, server half: making a guest id and hashing a device id.
 * The pure rules (id prefix, name rules, error texts) are in
 * shared/src/guest/guest.rules.ts, re-exported here so importers don't change.
 */
export * from '../../../shared/src/guest/guest.rules';

export function newGuestId(): string {
  return `${GUEST_ID_PREFIX}${randomUUID()}`;
}

/**
 * What a room keeps of a guest's browser: a SHA-256 of the device id the
 * client sends (a random id it keeps in localStorage), never the id itself,
 * which also works as a same-browser session takeover key. Null for a
 * missing or malformed id.
 */
export function deviceKey(deviceId: unknown): string | null {
  if (typeof deviceId !== 'string' || deviceId.length === 0 || deviceId.length > 128) return null;
  return createHash('sha256').update(`bingo-device/v1:${deviceId}`).digest('hex').slice(0, 32);
}
