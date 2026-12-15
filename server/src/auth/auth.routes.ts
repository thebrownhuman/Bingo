import { Response, Router } from 'express';
import { authService } from './auth.service';
import { requireAuthAllowingPasswordChange, AuthedRequest, SESSION_REVOKED_CODE } from './auth.middleware';
import { AccountSaveRefused, userStore } from '../db/userStore';
import { LoginRateLimiter, passwordGuessLimiter } from './loginRateLimiter';
import { newPasswordError } from './passwordRules';
import { notifySessionsRevoked } from './sessionRevocation';
import { asyncRoute } from './asyncRoute';
import { passwordHasher } from './passwordHasher';
import { PASSWORD_JOBS_LIMIT_MESSAGE, passwordJobLimiter } from './passwordJobLimiter';

export const authRouter = Router();

/** Sends the 429 when the password-guess limiter says no. Returns true if it did. */
function refuseIfRateLimited(res: Response, ip: string, username: string): boolean {
  const limit = passwordGuessLimiter.check(ip, username);
  if (limit.allowed) return false;
  res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
  res.status(429).json({ error: { message: LoginRateLimiter.message(limit.retryAfterMs) } });
  return true;
}

/** Runs `work` holding one of this IP's password-job slots, or answers 429 when it has none free. */
async function withPasswordSlot(res: Response, ip: string, work: () => Promise<void>): Promise<void> {
  if (!passwordJobLimiter.tryAcquire(ip)) {
    res.setHeader('Retry-After', '1');
    res.status(429).json({ error: { message: PASSWORD_JOBS_LIMIT_MESSAGE } });
    return;
  }
  try {
    await work();
  } finally {
    passwordJobLimiter.release(ip);
  }
}

authRouter.post(
  '/login',
  asyncRoute(async (req, res) => {
    const { username, password, remember } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      res.status(400).json({ error: { message: 'Enter a username and password.' } });
      return;
    }
    const name = username.trim();
    // req.ip honours X-Forwarded-For only as far as `trust proxy` allows (see app.ts).
    const ip = req.ip ?? 'unknown';
    if (refuseIfRateLimited(res, ip, name)) return;
    // An unknown or invalid username (e.g. a path-traversal attempt) fails
    // exactly like a wrong password, timing included.
    await withPasswordSlot(res, ip, async () => {
      const result = await authService.login(name, password, remember === true);
      if (!result) {
        passwordGuessLimiter.recordFailure(ip, name);
        res.status(401).json({ error: { message: "Those credentials don't match." } });
        return;
      }
      passwordGuessLimiter.reset(ip, name);
      console.log(`[auth] sign-in method="password" user=${JSON.stringify(result.user.username)} ip=${JSON.stringify(ip)}`);
      res.json(result);
    });
  })
);

/**
 * Changes the caller's own password. Every other session of the account is
 * signed out; the caller gets a fresh token in the response so it stays
 * signed in, and may name its own socket (`socketId`) to keep it connected.
 * Open to an account that must change its password (the only thing it may
 * do), and clears that flag.
 */
authRouter.post(
  '/change-password',
  requireAuthAllowingPasswordChange,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const { currentPassword, newPassword, socketId } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      res.status(400).json({ error: { message: 'Enter your current and new password.' } });
      return;
    }
    const ruleError = newPasswordError(newPassword);
    if (ruleError) {
      res.status(400).json({ error: { message: ruleError } });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({ error: { message: 'Choose a new password that is different from your current one.' } });
      return;
    }
    const user = userStore.byUsername(req.user!.username);
    if (!user || user.id !== req.user!.userId) {
      res.status(404).json({ error: { message: 'Account not found.' } });
      return;
    }
    const ip = req.ip ?? 'unknown';
    if (refuseIfRateLimited(res, ip, user.username)) return;
    await withPasswordSlot(res, ip, async () => {
      const valid = typeof user.passwordHash === 'string' && (await passwordHasher.compare(currentPassword, user.passwordHash));
      if (!valid) {
        passwordGuessLimiter.recordFailure(ip, user.username);
        res.status(401).json({ error: { message: 'Current password is incorrect.' } });
        return;
      }
      passwordGuessLimiter.reset(ip, user.username);
      user.passwordHash = await passwordHasher.hash(newPassword);
      user.mustChangePassword = false;
      let saved;
      try {
        // Only if no reset or other password change landed while this one was hashing: that one signed this session out.
        saved = await userStore.upsert(user, { revokeSessions: true, expectTokenVersion: user.tokenVersion });
      } catch (err) {
        if (!(err instanceof AccountSaveRefused)) throw err;
        if (err.reason === 'account_changed') {
          res.status(401).json({ error: { message: 'You were signed out. Sign in again.', code: SESSION_REVOKED_CODE } });
        } else {
          res.status(404).json({ error: { message: 'Account not found.' } });
        }
        return;
      }
      notifySessionsRevoked(saved.id, typeof socketId === 'string' ? socketId : undefined);
      // Same lifetime as the token it replaces, so "remember me" survives a password change.
      const remember = req.authToken ? authService.isRememberToken(req.authToken) : false;
      res.json({ ok: true, token: authService.issueToken(saved, remember), user: authService.publicUser(saved) });
    });
  })
);
