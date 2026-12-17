import express, { ErrorRequestHandler, Router } from 'express';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { userStore } from '../db/userStore';
import { BOT_LEVELS, BotLevel, GameRecord, PublicAvatar, StoredPattern, User } from '../types';
import { BADGES } from './badges';
import { seasonBadgesHeld } from '../seasons/season.badges';
import { PHOTO_TOKEN, SAFE_USER_ID, parseAvatarChoice, publicAvatar } from './avatar';
import { MAX_PHOTO_BYTES, avatarPhotos, sniffPhotoType } from './avatar.photos';
import { emptyTotals } from './stats';

/**
 * Profiles: `/api/profile/:userId` for any signed-in account (guests are
 * refused by requireAuth), and `/api/profile/me/...` to change your own
 * avatar. Photos are served by `avatarsRouter` without auth: an <img> can't
 * send the Bearer token, and the random token in the URL is the capability.
 */
export const profileRouter = Router();
export const avatarsRouter = Router();

/** How many recent games and rivals a profile lists. */
export const PROFILE_RECENT_GAMES = 10;
export const PROFILE_RIVALS = 6;

export interface ProfileRecentGame {
  playedAt: string;
  won: boolean;
  coWin: boolean;
  quit: boolean;
  calls: number | null;
  lines: number | null;
  opponents: string[];
  winners: string[] | null;
  /** Only on a 6x6 game (6 lines win); absent means 5x5. */
  boardSize?: 6;
  /** Only on a Speed game (10 s turns, fast bots). */
  speed?: true;
  /** Only on a Blind game (line counts hidden until the end). */
  blind?: true;
  /** Only on a pattern game (`lines` is then pattern cells marked); absent means Classic. */
  pattern?: StoredPattern;
}

export interface ProfileRival {
  userId: string;
  displayName: string;
  avatar: PublicAvatar | null;
  /** From the profile owner's side: their wins, the rival's wins, games together. */
  wins: number;
  losses: number;
  games: number;
}

export interface ProfileResponse {
  userId: string;
  displayName: string;
  avatar: PublicAvatar | null;
  /** Epoch ms, or null when unknown (an old account with no games). */
  memberSince: number | null;
  you: boolean;
  stats: {
    games: number;
    wins: number;
    coWins: number;
    winRate: number;
    currentStreak: number;
    bestStreak: number;
    /** Fewest calls in a 5x5 win. */
    fastestWin: number | null;
    /** Fewest calls in a 6x6 win. */
    fastestWin6: number | null;
    bots: Record<BotLevel, { games: number; wins: number }>;
  };
  badges: { id: string; name: string; icon: string; how: string; earnedAt: number | null }[];
  recent: ProfileRecentGame[];
  /** The viewer against this player (null on your own profile, or before you've played each other). */
  versus: { wins: number; losses: number; games: number } | null;
  /** Best-of series between the viewer and this player, from the viewer's side; null on your own profile or before the first. */
  seriesVersus: { wins: number; losses: number; series: number } | null;
  rivals: ProfileRival[];
}

function memberSince(user: User): number | null {
  if (typeof user.createdAt === 'number') return user.createdAt;
  // Accounts made before profiles: their oldest kept game is the best we know.
  const oldest = user.games.length ? Date.parse(user.games[user.games.length - 1].playedAt) : NaN;
  return Number.isFinite(oldest) ? oldest : null;
}

function recentGame(g: GameRecord): ProfileRecentGame {
  return {
    playedAt: g.playedAt,
    won: g.won,
    coWin: g.coWin === true,
    quit: g.quit === true,
    calls: g.calls ?? null,
    lines: g.lines ?? null,
    opponents: g.opponents,
    winners: g.winners ?? null,
    ...(g.boardSize === 6 ? { boardSize: 6 as const } : {}),
    ...(g.speed === true ? { speed: true as const } : {}),
    ...(g.blind === true ? { blind: true as const } : {}),
    ...(g.pattern !== undefined ? { pattern: g.pattern } : {}),
  };
}

export function buildProfile(user: User, viewerId: string): ProfileResponse {
  const totals = user.totals ?? emptyTotals();
  const games = user.gamesPlayed ?? user.games.length;
  const wins = user.gamesWon ?? user.games.filter((g) => g.won).length;
  const bots = Object.fromEntries(
    BOT_LEVELS.map((level) => {
      const [g, w] = user.botRecord?.[level] ?? [0, 0];
      return [level, { games: g, wins: w }];
    })
  ) as Record<BotLevel, { games: number; wins: number }>;
  const held = user.badges ?? {};
  const rivals: ProfileRival[] = [];
  for (const [id, [w, l, g]] of Object.entries(totals.h2h).sort((a, b) => b[1][2] - a[1][2])) {
    if (rivals.length >= PROFILE_RIVALS) break;
    const rival = userStore.byId(id);
    // A deleted account drops out of the list.
    if (!rival) continue;
    rivals.push({ userId: id, displayName: rival.displayName, avatar: publicAvatar(id, rival.avatar), wins: w, losses: l, games: g });
  }
  const own = user.id === viewerId;
  const vs = own ? undefined : totals.h2h[viewerId];
  const svs = own ? undefined : totals.seriesH2h[viewerId];
  return {
    userId: user.id,
    displayName: user.displayName,
    avatar: publicAvatar(user.id, user.avatar),
    memberSince: memberSince(user),
    you: own,
    stats: {
      games,
      wins,
      coWins: totals.coWins,
      winRate: games ? Math.round((wins / games) * 10_000) / 10_000 : 0,
      currentStreak: totals.currentStreak,
      bestStreak: totals.bestStreak,
      fastestWin: totals.fastestWin,
      fastestWin6: totals.fastestWin6 ?? null,
      bots,
    },
    badges: [
      ...BADGES.map((b) => ({ id: b.id, name: b.name, icon: b.icon, how: b.how, earnedAt: b.id in held ? held[b.id] : null })),
      // Season podium badges: one per finish, shown only once earned (there is no end to the list of seasons to lock).
      ...seasonBadgesHeld(held),
    ],
    recent: user.games.slice(0, PROFILE_RECENT_GAMES).map(recentGame),
    // Stored on the profile owner's side, so flipped to the viewer's.
    versus: vs ? { wins: vs[1], losses: vs[0], games: vs[2] } : null,
    seriesVersus: svs ? { wins: svs[1], losses: svs[0], series: svs[2] } : null,
    rivals,
  };
}

function myId(req: AuthedRequest): string {
  return req.user!.userId;
}

profileRouter.get('/:userId', requireAuth, (req: AuthedRequest, res) => {
  const id = req.params.userId === 'me' ? myId(req) : req.params.userId;
  const user = SAFE_USER_ID.test(id) ? userStore.byId(id) : undefined;
  if (!user) {
    res.status(404).json({ error: { message: 'No player with that id.' } });
    return;
  }
  res.json(buildProfile(user, myId(req)));
});

/** Picks the emoji avatar; an uploaded photo stays and still shows in front of it. */
profileRouter.put('/me/avatar', requireAuth, (req: AuthedRequest, res) => {
  const choice = parseAvatarChoice(req.body);
  if (!choice) {
    res.status(400).json({ error: { message: 'Pick an emoji and a colour from the lists.' } });
    return;
  }
  const current = userStore.byId(myId(req));
  const saved = userStore.setAvatar(myId(req), current?.avatar?.photo ? { ...choice, photo: current.avatar.photo } : choice);
  if (saved === undefined) {
    res.status(404).json({ error: { message: 'No player with that id.' } });
    return;
  }
  res.json({ avatar: publicAvatar(myId(req), saved) });
});

/** Back to the default look: no emoji, no photo. */
profileRouter.delete('/me/avatar', requireAuth, (req: AuthedRequest, res) => {
  const current = userStore.byId(myId(req));
  if (current?.avatar?.photo) avatarPhotos.remove(current.id, current.avatar.photo);
  userStore.setAvatar(myId(req), null);
  res.json({ avatar: null });
});

const PHOTO_TOO_BIG = `That photo is too big. The limit is ${Math.round(MAX_PHOTO_BYTES / 1024)} KB.`;

/**
 * Uploads a photo as the raw request body (any content type: the bytes
 * decide). Only WebP, JPEG and PNG, at most MAX_PHOTO_BYTES, and at most
 * PHOTO_UPLOADS_PER_WINDOW tries an hour per account.
 */
profileRouter.post(
  '/me/photo',
  requireAuth,
  (req: AuthedRequest, res, next) => {
    if (!avatarPhotos.allowUpload(myId(req))) {
      res.status(429).json({ error: { message: 'Too many photo uploads. Try again later.' } });
      return;
    }
    const length = Number(req.headers['content-length']);
    if (Number.isFinite(length) && length > MAX_PHOTO_BYTES) {
      res.status(413).json({ error: { message: PHOTO_TOO_BIG } });
      return;
    }
    next();
  },
  express.raw({ type: () => true, limit: MAX_PHOTO_BYTES }),
  async (req: AuthedRequest, res, next) => {
    try {
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const type = sniffPhotoType(bytes);
      if (!type) {
        res.status(415).json({ error: { message: 'Upload a WebP, JPEG or PNG image.' } });
        return;
      }
      const userId = myId(req);
      const before = userStore.byId(userId);
      if (!before) {
        res.status(404).json({ error: { message: 'No player with that id.' } });
        return;
      }
      const token = await avatarPhotos.save(userId, bytes, type);
      const base = before.avatar ?? { emoji: '', color: '' };
      const saved = userStore.setAvatar(userId, { emoji: base.emoji, color: base.color, photo: token });
      if (saved === undefined) {
        // Deleted while the file was written.
        avatarPhotos.remove(userId, token);
        res.status(404).json({ error: { message: 'No player with that id.' } });
        return;
      }
      if (before.avatar?.photo) avatarPhotos.remove(userId, before.avatar.photo);
      res.json({ avatar: publicAvatar(userId, saved) });
    } catch (err) {
      next(err);
    }
  }
);

/** Removes the photo; the emoji (or the default look) shows again. */
profileRouter.delete('/me/photo', requireAuth, (req: AuthedRequest, res) => {
  const userId = myId(req);
  const current = userStore.byId(userId);
  const avatar = current?.avatar;
  if (avatar?.photo) avatarPhotos.remove(userId, avatar.photo);
  const next = avatar && avatar.emoji ? { emoji: avatar.emoji, color: avatar.color } : null;
  userStore.setAvatar(userId, next);
  res.json({ avatar: publicAvatar(userId, next) });
});

/** express.raw's own 413 (a body bigger than its header said, or chunked) as the same JSON answer. */
const photoErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (err && (err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: { message: PHOTO_TOO_BIG } });
    return;
  }
  next(err);
};
profileRouter.use(photoErrors);

/**
 * Serves a photo by account id and token. Only the account's current photo
 * is served; any old or made-up token is a 404. The type is taken from the
 * bytes, never from the request, with nosniff and a year of caching (a new
 * photo has a new URL).
 */
avatarsRouter.get('/:userId/:token', async (req, res, next) => {
  try {
    const { userId, token } = req.params;
    const user = SAFE_USER_ID.test(userId) && PHOTO_TOKEN.test(token) ? userStore.byId(userId) : undefined;
    const photo = user?.avatar?.photo === token ? await avatarPhotos.read(userId, token) : null;
    res.set('X-Content-Type-Options', 'nosniff');
    if (!photo) {
      res.status(404).json({ error: { message: 'No such photo.' } });
      return;
    }
    res.set('Content-Type', photo.type);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(photo.bytes);
  } catch (err) {
    next(err);
  }
});
