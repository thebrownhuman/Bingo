import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { authService } from './auth.service';
import { requireAuth, AuthedRequest } from './auth.middleware';
import { userStore } from '../db/userStore';
import { loginRateLimiter, LoginRateLimiter } from './loginRateLimiter';

export const authRouter = Router();

authRouter.post('/login', (req, res) => {
  const { username, password, remember } = req.body ?? {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    res.status(400).json({ error: { message: 'Enter a username and password.' } });
    return;
  }
  const name = username.trim();
  // req.ip honours X-Forwarded-For only as far as `trust proxy` allows (see index.ts).
  const ip = req.ip ?? 'unknown';
  const limit = loginRateLimiter.check(ip, name);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    res.status(429).json({ error: { message: LoginRateLimiter.message(limit.retryAfterMs) } });
    return;
  }
  // An invalid username (e.g. a path-traversal attempt) simply fails like a wrong
  // password, so the response doesn't reveal anything about the file layout.
  const result = authService.login(name, password, remember === true);
  if (!result) {
    loginRateLimiter.recordFailure(ip, name);
    res.status(401).json({ error: { message: "Those credentials don't match." } });
    return;
  }
  loginRateLimiter.reset(ip, name);
  res.json(result);
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: { message: 'Enter your current and new password.' } });
    return;
  }
  if (String(newPassword).length < 6) {
    res.status(400).json({ error: { message: 'New password must be at least 6 characters.' } });
    return;
  }
  const user = userStore.byId(req.user!.userId);
  if (!user) {
    res.status(404).json({ error: { message: 'Account not found.' } });
    return;
  }
  if (typeof user.passwordHash !== 'string' || !bcrypt.compareSync(String(currentPassword), user.passwordHash)) {
    res.status(401).json({ error: { message: 'Current password is incorrect.' } });
    return;
  }
  user.passwordHash = bcrypt.hashSync(String(newPassword), 10);
  userStore.upsert(user);
  res.json({ ok: true });
});
