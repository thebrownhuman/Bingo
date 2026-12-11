import jwt from 'jsonwebtoken';
import { derivedTokenKey } from '../auth/auth.service';
import { isRoomCode } from '../party/party.store';
import { cleanGuestName, isGuestId } from './guest.identity';

/**
 * Guest pass: a short-lived token for one guest in one room.
 *
 * - Signed with its own key (derived from JWT_SECRET), with `typ: 'guest'`
 *   and audience `bingo-guest`. Account token checks refuse it, and this
 *   check refuses account tokens.
 * - Bound to one room instance: the room code plus that room's `createdAt`.
 *   A room code freed when a party closes and later reused by a new room
 *   does not let an old pass in.
 * - Carries the guest's id and display name, both chosen at mint time.
 *   Nothing is stored server-side: the identity lives as long as the token
 *   and the room it names.
 */
export const GUEST_TOKEN_EXPIRY_SECONDS = 4 * 60 * 60; // 4 hours: a long party night, not a session that outlives it
const GUEST_TOKEN_TYPE = 'guest';
const GUEST_AUDIENCE = 'bingo-guest';
const JWT_ALGORITHM = 'HS256';
const KEY = derivedTokenKey('guest-pass/v1');

export interface GuestPass {
  guestId: string;
  displayName: string;
  roomCode: string;
  /** `createdAt` of the room this pass was minted for. */
  roomCreatedAt: number;
}

interface GuestClaims {
  typ: typeof GUEST_TOKEN_TYPE;
  gid: string;
  name: string;
  room: string;
  rc: number;
}

export const guestTokens = {
  issue(pass: GuestPass): { token: string; expiresAt: number } {
    const claims: GuestClaims = {
      typ: GUEST_TOKEN_TYPE,
      gid: pass.guestId,
      name: pass.displayName,
      room: pass.roomCode,
      rc: pass.roomCreatedAt,
    };
    const token = jwt.sign(claims, KEY, {
      algorithm: JWT_ALGORITHM,
      audience: GUEST_AUDIENCE,
      expiresIn: GUEST_TOKEN_EXPIRY_SECONDS,
    });
    const exp = (jwt.decode(token) as { exp: number }).exp;
    return { token, expiresAt: exp * 1000 };
  },

  /** Signature, audience, expiry and every claim's shape. Null for anything else, account tokens included. */
  verify(token: unknown): GuestPass | null {
    if (typeof token !== 'string' || token.length > 2048) return null;
    try {
      const decoded = jwt.verify(token, KEY, { algorithms: [JWT_ALGORITHM], audience: GUEST_AUDIENCE });
      if (!decoded || typeof decoded !== 'object') return null;
      const { typ, gid, name, room, rc } = decoded as Record<string, unknown>;
      if (typ !== GUEST_TOKEN_TYPE) return null;
      if (typeof gid !== 'string' || gid.length > 64 || !isGuestId(gid)) return null;
      if (typeof name !== 'string' || cleanGuestName(name) !== name) return null;
      if (!isRoomCode(room)) return null;
      if (typeof rc !== 'number' || !Number.isFinite(rc)) return null;
      return { guestId: gid, displayName: name, roomCode: room, roomCreatedAt: rc };
    } catch {
      return null;
    }
  },
};
