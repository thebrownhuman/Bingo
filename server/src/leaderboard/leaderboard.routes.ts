import { Router } from 'express';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { asyncRoute } from '../auth/asyncRoute';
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
