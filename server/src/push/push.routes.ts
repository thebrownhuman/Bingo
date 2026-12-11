import { Router } from 'express';
import { asyncRoute } from '../auth/asyncRoute';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { LoginRateLimiter } from '../auth/loginRateLimiter';
import { parseSubscription, pushService } from './push.service';
import { pushStore } from './push.store';

/**
 * Subscribe/unsubscribe changes per account: 30 per 15 minutes. Every call
 * counts. A real device subscribes once and re-sends its subscription on
 * app start, so this only stops a client hammering the disk.
 */
export const pushRouteLimiter = new LoginRateLimiter({ maxAttempts: 30, windowMs: 15 * 60 * 1000 });
const LIMIT_KEY = 'push';

export const SUBSCRIPTION_INVALID_MESSAGE = 'Not a valid push subscription.';
const OFF_MESSAGE = 'Push alerts are not set up on this server.';

export const pushRouter = Router();

/**
 * Whether alerts are on, and the key to subscribe with:
 * `{ enabled: true, publicKey }` | `{ enabled: false }`. Signed-out is fine:
 * the public key is public.
 */
pushRouter.get('/key', (_req, res) => {
  const publicKey = pushService.publicKey;
  res.json(publicKey ? { enabled: true, publicKey } : { enabled: false });
});

/** Takes one charge from the caller's budget; answers 429 and returns false when it is spent. */
function withinLimit(req: AuthedRequest, res: import('express').Response): boolean {
  const userId = req.user!.userId;
  const limit = pushRouteLimiter.check(userId, LIMIT_KEY);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    res.status(429).json({ error: { message: LoginRateLimiter.message(limit.retryAfterMs) } });
    return false;
  }
  pushRouteLimiter.recordFailure(userId, LIMIT_KEY);
  return true;
}

/** Saves this device's subscription (`PushSubscription.toJSON()`) for the signed-in account. */
pushRouter.post(
  '/subscribe',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    if (!pushService.enabled) {
      res.status(404).json({ error: { message: OFF_MESSAGE } });
      return;
    }
    if (!withinLimit(req, res)) return;
    const sub = parseSubscription(req.body?.subscription ?? req.body);
    if (!sub) {
      res.status(400).json({ error: { message: SUBSCRIPTION_INVALID_MESSAGE } });
      return;
    }
    await pushStore.add(req.user!.userId, sub);
    res.status(204).end();
  })
);

/** Forgets one device of the signed-in account: `{ endpoint }`. Answers 204 even if it wasn't stored. */
pushRouter.post(
  '/unsubscribe',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    if (!withinLimit(req, res)) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 1024) {
      res.status(400).json({ error: { message: SUBSCRIPTION_INVALID_MESSAGE } });
      return;
    }
    await pushStore.remove(req.user!.userId, endpoint);
    res.status(204).end();
  })
);
