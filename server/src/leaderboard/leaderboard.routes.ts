import { Router } from 'express';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { asyncRoute } from '../auth/asyncRoute';
import { SeasonError, seasonService } from '../seasons/season.service';
import { LEADERBOARD_PERIODS, LeaderboardPeriod, leaderboardService } from './leaderboard.service';

export const leaderboardRouter = Router();

const isPeriod = (value: unknown): value is LeaderboardPeriod =>
  typeof value === 'string' && (LEADERBOARD_PERIODS as readonly string[]).includes(value);

/**
 * GET /api/leaderboard?period=all|month|week (default all). Accounts only:
 * requireAuth turns a guest pass away with a 403, and nothing is ever
 * recorded for guests or practice games anyway.
 */
leaderboardRouter.get(
  '/',
  requireAuth,
  asyncRoute(async (req: AuthedRequest, res) => {
    const period = req.query.period ?? 'all';
    if (!isPeriod(period)) {
      res.status(400).json({ error: { message: 'period must be all, month or week.' } });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json(await leaderboardService.get(period, req.user!.userId));
  })
);

/** GET /api/leaderboard/seasons: the running season's key and the past seasons that had games, newest first. */
leaderboardRouter.get(
  '/seasons',
  requireAuth,
  asyncRoute(async (_req: AuthedRequest, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await seasonService.list());
  })
);

/**
 * GET /api/leaderboard/seasons/:key (YYYY-MM, IST): one season's board. The
 * running season is live, a past one is the frozen final standings. A key that
 * is malformed or in the future is a 400, one before the first game a 404.
 */
leaderboardRouter.get(
  '/seasons/:key',
  requireAuth,
  asyncRoute(async (req: AuthedRequest, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await seasonService.get(req.params.key, req.user!.userId));
    } catch (err) {
      if (!(err instanceof SeasonError)) throw err;
      res.status(err.status).json({ error: { message: err.message } });
    }
  })
);
