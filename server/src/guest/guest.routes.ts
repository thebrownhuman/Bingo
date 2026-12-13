import { Router } from 'express';
import { JOIN_ERROR, missingRoomError } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import {
  cleanGuestName,
  deviceKey,
  GUEST_BOT_NAME_ERROR,
  GUEST_KICKED_ERROR,
  GUEST_NAME_RULE_MESSAGE,
  GUEST_NAME_TAKEN_ERROR,
  isBotStyleName,
  newGuestId,
  sameDisplayName,
} from './guest.identity';
import { GUEST_CODE_LIMIT_MESSAGE, guestCodeLimiter } from './guest.limiter';
import { guestTokens } from './guest.token';
import { guestAvatarStore, parseAvatarChoice } from '../profile/avatar';

export const guestRouter = Router();

/**
 * Mints a guest pass for one room: `{ roomCode, displayName, deviceId? }` →
 * `{ token, expiresAt, user }`. Only for a room that exists, is still in
 * setup and has a free seat, only under a name nobody in that room uses,
 * and never for a browser (`deviceId`, the client's stored random id) whose
 * guest the host kicked from that room (403). The seat itself is taken by `party:join` over the socket, which
 * checks all of that again. No account is created and nothing is stored.
 *
 * A wrong room code (unknown, closed, started, full or malformed) gets the
 * same 404 whatever the reason and counts against the caller's IP and device
 * id; 10 of those in 15 minutes and every try is refused with a 429 until the
 * window runs out (see guest.limiter.ts). Good codes never count.
 */
guestRouter.post('/join', (req, res) => {
  // req.ip honours X-Forwarded-For only as far as `trust proxy` allows (see app.ts).
  const ip = req.ip ?? 'unknown';
  const { roomCode, displayName, deviceId, avatar } = req.body ?? {};
  const device = deviceKey(deviceId);
  // Room-code guessing guard (see guest.limiter.ts): only failed codes count.
  const limit = guestCodeLimiter.check(ip, device);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    res.status(429).json({ error: { message: GUEST_CODE_LIMIT_MESSAGE } });
    return;
  }

  const name = cleanGuestName(displayName);
  if (!name) {
    // Answered before the room is looked up, so it says nothing about the code.
    res.status(400).json({ error: { message: GUEST_NAME_RULE_MESSAGE } });
    return;
  }
  const party = partyStore.get(roomCode);
  // One generic answer for a missing, started or full room, as on party:join.
  if (!party || party.status !== 'setup' || party.players.size >= party.maxPlayers) {
    guestCodeLimiter.recordFailure(ip, device);
    // A room its host closed says so; anything else gets the generic answer.
    res.status(404).json({ error: { message: party ? JOIN_ERROR : missingRoomError(roomCode) } });
    return;
  }
  // Only a browser that was in this room can get this answer, so it gives nothing away.
  if (device !== null && party.kickedGuests.deviceKeys.has(device)) {
    res.status(403).json({ error: { message: GUEST_KICKED_ERROR } });
    return;
  }
  if (isBotStyleName(name)) {
    res.status(400).json({ error: { message: GUEST_BOT_NAME_ERROR } });
    return;
  }
  if ([...party.players.values()].some((p) => sameDisplayName(p.displayName, name))) {
    res.status(409).json({ error: { message: GUEST_NAME_TAKEN_ERROR } });
    return;
  }
  const guestId = newGuestId();
  // An emoji avatar for this session only, kept in memory (see profile/avatar.ts).
  const choice = parseAvatarChoice(avatar);
  if (choice) guestAvatarStore.set(guestId, choice);
  const { token, expiresAt } = guestTokens.issue({
    guestId,
    displayName: name,
    roomCode: party.roomCode,
    roomCreatedAt: party.createdAt,
  });
  res.json({
    token,
    expiresAt,
    user: { userId: guestId, username: '', displayName: name, role: 'player', mustChangePassword: false, guest: true, roomCode: party.roomCode },
  });
});
