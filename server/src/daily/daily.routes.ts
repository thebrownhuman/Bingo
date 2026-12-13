import { Request, Router } from 'express';
import { authService } from '../auth/auth.service';
import { guestTokens } from '../guest/guest.token';
import {
  GUEST_BOT_NAME_ERROR,
  GUEST_NAME_RULE_MESSAGE,
  cleanGuestName,
  deviceKey,
  isBotStyleName,
  newGuestId,
} from '../guest/guest.identity';
import { isDay, istDay } from './daily.calendar';
import { dailyBoard, dailyStatus, isDailyBoardScope, startDaily } from './daily.service';

export const dailyRouter = Router();

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Viewer {
  userId: string;
  guest: boolean;
}

/**
 * Who is asking, if anyone: an account token, or a guest pass. A missing,
 * expired or refused token just means "signed out" here: the daily's status
 * and board are public (names only, as on the leaderboard).
 */
function viewerOf(req: Request): Viewer | null {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  if (!token) return null;
  const result = authService.authenticate(token);
  if (result.ok) return { userId: result.user.userId, guest: false };
  const pass = guestTokens.verify(token);
  return pass ? { userId: pass.guestId, guest: true } : null;
}

/** GET /api/daily: today's daily (number, countdown, opponents) and, for an account, its attempt and streak. */
dailyRouter.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(dailyStatus(viewerOf(req)));
});

/** GET /api/daily/board?scope=all|friends&day=YYYY-MM-DD (default: all, today). Friends needs an account. */
dailyRouter.get('/board', (req, res) => {
  const scope = req.query.scope ?? 'all';
  const day = req.query.day ?? istDay(Date.now());
  if (!isDailyBoardScope(scope)) {
    res.status(400).json({ error: { message: 'scope must be all or friends.' } });
    return;
  }
  if (!isDay(day)) {
    res.status(400).json({ error: { message: 'day must be a date, YYYY-MM-DD.' } });
    return;
  }
  const viewer = viewerOf(req);
  const account = viewer && !viewer.guest ? viewer.userId : null;
  if (scope === 'friends' && !account) {
    res.status(403).json({ error: { message: 'Sign in to see your friends.' } });
    return;
  }
  res.set('Cache-Control', 'no-store');
  res.json(dailyBoard(day, account, scope));
});

/** Daily rooms a guest may open per IP in the window: each seats three bots. */
export const DAILY_GUEST_MAX = 6;
export const DAILY_GUEST_WINDOW_MS = 10 * 60_000;
const guestStarts = new Map<string, number[]>();

function guestStartAllowed(ip: string, now: number): boolean {
  const recent = (guestStarts.get(ip) ?? []).filter((at) => now - at < DAILY_GUEST_WINDOW_MS);
  if (recent.length >= DAILY_GUEST_MAX) {
    guestStarts.set(ip, recent);
    return false;
  }
  recent.push(now);
  guestStarts.set(ip, recent);
  // Keep the map from growing without bound.
  if (guestStarts.size > 5000) for (const [key, times] of guestStarts) if (times.every((at) => now - at >= DAILY_GUEST_WINDOW_MS)) guestStarts.delete(key);
  return true;
}

/** Tests. */
export function resetDailyGuestLimit(): void {
  guestStarts.clear();
}

/**
 * POST /api/daily/guest `{ displayName, deviceId? }`: today's daily for a
 * guest, never ranked. Makes the room (bots seated) and mints a guest pass
 * for it: `{ token, expiresAt, user, roomCode }`, the same shape as
 * /api/guest/join. The client then joins it over the socket like any guest.
 */
dailyRouter.post('/guest', (req, res) => {
  const { displayName, deviceId } = req.body ?? {};
  const name = cleanGuestName(displayName);
  if (!name) {
    res.status(400).json({ error: { message: GUEST_NAME_RULE_MESSAGE } });
    return;
  }
  if (isBotStyleName(name)) {
    res.status(400).json({ error: { message: GUEST_BOT_NAME_ERROR } });
    return;
  }
  if (!guestStartAllowed(req.ip ?? 'unknown', Date.now())) {
    res.status(429).json({ error: { message: 'Too many daily games from here. Wait a few minutes.' } });
    return;
  }
  const guestId = newGuestId();
  let party;
  try {
    party = startDaily({ userId: guestId, displayName: name, role: 'player', guest: true, deviceKey: deviceKey(deviceId) });
  } catch (err) {
    res.status(503).json({ error: { message: errorMessage(err) } });
    return;
  }
  const { token, expiresAt } = guestTokens.issue({ guestId, displayName: name, roomCode: party.roomCode, roomCreatedAt: party.createdAt });
  res.json({
    token,
    expiresAt,
    roomCode: party.roomCode,
    user: { userId: guestId, username: '', displayName: name, role: 'player', mustChangePassword: false, guest: true, roomCode: party.roomCode },
  });
});
