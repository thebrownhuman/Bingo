import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { buildGameNightIcs } from '../../../shared/src/gamenight/ics';
import { userStore } from '../db/userStore';
import { gameNightService } from './gamenight.service';
import { GameNightError } from './gamenight.types';

/**
 * Game nights over REST. Every route needs an account (a guest pass gets the
 * usual 403 from `requireAuth`), and every route that names a night answers
 * 404 to anyone who is neither its host nor invited, same as for an id that
 * doesn't exist. See docs/game-night.md.
 */
export const gameNightRouter = Router();

/** Runs a handler, turning a `GameNightError` into its status and `{ error: { message } }`. */
function handle(fn: (req: AuthedRequest, res: Response) => Promise<void> | void): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req as AuthedRequest, res))
      .catch((err: unknown) => {
        if (err instanceof GameNightError) {
          if (err.retryAfterMs) res.set('Retry-After', String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
          res.status(err.status).json({ error: { message: err.message } });
          return;
        }
        next(err);
      });
  };
}

const idOf = (req: Request): string => String(req.params.id ?? '');

/** The viewer's account, with the display name taken from the store (a token carries only the id). */
function viewer(req: AuthedRequest): { userId: string; displayName: string } {
  const userId = req.user!.userId;
  return { userId, displayName: userStore.byId(userId)?.displayName ?? req.user!.displayName ?? 'Someone' };
}

gameNightRouter.use(requireAuth);
gameNightRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/** GET /api/gamenights: the viewer's game nights (hosting and invited), soonest first. */
gameNightRouter.get(
  '/',
  handle((req, res) => {
    const nights = gameNightService.list(req.user!.userId).sort((a, b) => a.startsAt - b.startsAt);
    res.json({ nights, serverNow: gameNightService.clock() });
  }),
);

/** GET /api/gamenights/contacts: the people the viewer may invite. */
gameNightRouter.get(
  '/contacts',
  handle((req, res) => {
    res.json({ contacts: gameNightService.contacts(req.user!.userId) });
  }),
);

/** POST /api/gamenights `{ startsAt, title?, settings?, invitees? }` */
gameNightRouter.post(
  '/',
  handle(async (req, res) => {
    const night = await gameNightService.create(viewer(req), req.body ?? {});
    res.status(201).json({ night });
  }),
);

gameNightRouter.get(
  '/:id',
  handle((req, res) => {
    res.json({ night: gameNightService.get(idOf(req), req.user!.userId) });
  }),
);

/** PATCH /api/gamenights/:id `{ title?, startsAt?, settings? }`: host only, before the start. */
gameNightRouter.patch(
  '/:id',
  handle(async (req, res) => {
    res.json({ night: await gameNightService.edit(idOf(req), req.user!.userId, req.body ?? {}) });
  }),
);

/** POST /api/gamenights/:id/cancel: host only, before the start. */
gameNightRouter.post(
  '/:id/cancel',
  handle(async (req, res) => {
    res.json({ night: await gameNightService.cancel(idOf(req), req.user!.userId) });
  }),
);

/** POST /api/gamenights/:id/rsvp `{ answer: 'yes' | 'maybe' | 'no' }` */
gameNightRouter.post(
  '/:id/rsvp',
  handle(async (req, res) => {
    res.json({ night: await gameNightService.rsvp(idOf(req), req.user!.userId, req.body?.answer) });
  }),
);

/** The address the app is served from, for the links in the calendar file. */
function baseUrlOf(req: Request): string {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (/^https?:\/\//.test(origin)) return `${origin.replace(/\/+$/, '')}/bingo/`;
  return `${req.protocol}://${req.get('host') ?? 'localhost'}/bingo/`;
}

/** GET /api/gamenights/:id/ics: the calendar file (UTC start, a reminder 15 minutes before, the room link). */
gameNightRouter.get(
  '/:id/ics',
  handle((req, res) => {
    const night = gameNightService.record(idOf(req), req.user!.userId);
    if (night.status === 'cancelled') throw new GameNightError(409, 'This game night was cancelled.');
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="game-night.ics"');
    res.send(buildGameNightIcs(night, baseUrlOf(req), gameNightService.clock()));
  }),
);
