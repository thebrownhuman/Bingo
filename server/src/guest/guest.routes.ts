import { Router } from 'express';
import { LoginRateLimiter } from '../auth/loginRateLimiter';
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
import { guestTokens } from './guest.token';

/**
 * Guest passes minted per client IP: 20 per 15 minutes. Every attempt
 * counts, good or bad, so the route can't be used to probe room codes
 * (32^4 codes) or to churn out throwaway identities. 20 leaves room for a
 * whole party of guests behind one home Wi-Fi or carrier NAT, plus typos.
 * In-memory, like the login limiter; fine for this single-instance server.
 */
export const guestMintLimiter = new LoginRateLimiter({ maxAttempts: 20, windowMs: 15 * 60 * 1000 });
const MINT_KEY = 'guest-mint';

export const guestRouter = Router();

/**
 * Mints a guest pass for one room: `{ roomCode, displayName, deviceId? }` →
 * `{ token, expiresAt, user }`. Only for a room that exists, is still in
 * setup and has a free seat, only under a name nobody in that room uses,
 * and never for a browser (`deviceId`, the client's stored random id) whose
 * guest the host kicked from that room (403). The seat itself is taken by `party:join` over the socket, which
 * checks all of that again. No account is created and nothing is stored.
 */
guestRouter.post('/join', (req, res) => {
  // req.ip honours X-Forwarded-For only as far as `trust proxy` allows (see app.ts).
  const ip = req.ip ?? 'unknown';
  const limit = guestMintLimiter.check(ip, MINT_KEY);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    res.status(429).json({ error: { message: LoginRateLimiter.message(limit.retryAfterMs) } });
    return;
  }
  guestMintLimiter.recordFailure(ip, MINT_KEY);

  const { roomCode, displayName, deviceId } = req.body ?? {};
  const name = cleanGuestName(displayName);
  if (!name) {
    res.status(400).json({ error: { message: GUEST_NAME_RULE_MESSAGE } });
    return;
  }
  const party = partyStore.get(roomCode);
  // One generic answer for a missing, started or full room, as on party:join.
  if (!party || party.status !== 'setup' || party.players.size >= party.maxPlayers) {
    // A room its host closed says so; anything else gets the generic answer.
    res.status(404).json({ error: { message: party ? JOIN_ERROR : missingRoomError(roomCode) } });
    return;
  }
  // Only a browser that was in this room can get this answer, so it gives nothing away.
  const device = deviceKey(deviceId);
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
