import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { requireAdmin, AuthedRequest } from '../auth/auth.middleware';
import { userStore } from '../db/userStore';
import { User } from '../types';
import { isValidUsername, USERNAME_RULE_MESSAGE } from '../db/username';
import { newPasswordError } from '../auth/passwordRules';
import { bumpTokenVersion, notifySessionsRevoked } from '../auth/sessionRevocation';
import { asyncRoute } from '../auth/asyncRoute';

const DISPLAY_NAME_MAX = 40;

export const adminRouter = Router();

function toPublicUser(user: User) {
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role };
}

adminRouter.get('/users', requireAdmin, (_req, res) => {
  res.json({ users: userStore.all().map(toPublicUser) });
});

adminRouter.post(
  '/users',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { username, password, displayName } = req.body ?? {};
    if (!username || !password || !displayName) {
      res.status(400).json({ error: { message: 'Enter a username, password, and display name.' } });
      return;
    }
    const passwordError = newPasswordError(password);
    if (passwordError) {
      res.status(400).json({ error: { message: passwordError } });
      return;
    }
    const cleanUsername = String(username).trim();
    const cleanDisplayName = String(displayName).trim();
    if (!isValidUsername(cleanUsername)) {
      res.status(400).json({ error: { message: USERNAME_RULE_MESSAGE } });
      return;
    }
    if (cleanDisplayName.length < 1 || cleanDisplayName.length > DISPLAY_NAME_MAX) {
      res.status(400).json({ error: { message: `Display name must be 1-${DISPLAY_NAME_MAX} characters.` } });
      return;
    }
    if (userStore.byUsername(cleanUsername)) {
      res.status(409).json({ error: { message: 'That username is already taken.' } });
      return;
    }
    const user: User = {
      id: randomUUID(),
      username: cleanUsername,
      passwordHash: await bcrypt.hash(String(password), 10),
      displayName: cleanDisplayName,
      role: 'player',
      tokenVersion: 0,
      // The admin picked this password, so the player picks their own on first sign-in.
      mustChangePassword: true,
      games: [],
    };
    await userStore.upsert(user);
    res.json({ user: toPublicUser(user) });
  })
);

/** Resets a player's password, signs that player out everywhere and makes them pick a new one at next sign-in. */
adminRouter.post(
  '/users/password',
  requireAdmin,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const { userId, newPassword } = req.body ?? {};
    if (!userId || !newPassword) {
      res.status(400).json({ error: { message: 'Missing userId or newPassword.' } });
      return;
    }
    const passwordError = newPasswordError(newPassword);
    if (passwordError) {
      res.status(400).json({ error: { message: passwordError } });
      return;
    }
    const target = userStore.byId(userId);
    if (!target) {
      res.status(404).json({ error: { message: 'That account no longer exists.' } });
      return;
    }
    if (target.role === 'admin' || target.role === 'super_admin') {
      res.status(403).json({ error: { message: 'Admin passwords cannot be changed here.' } });
      return;
    }
    target.passwordHash = await bcrypt.hash(String(newPassword), 10);
    target.mustChangePassword = true;
    bumpTokenVersion(target);
    await userStore.upsert(target);
    notifySessionsRevoked(target.id);
    res.json({ ok: true });
  })
);

/** Deletes a player account and signs it out everywhere. */
adminRouter.post('/users/delete', requireAdmin, (req: AuthedRequest, res) => {
  const { userId } = req.body ?? {};
  if (!userId) {
    res.status(400).json({ error: { message: 'Missing userId.' } });
    return;
  }
  const target = userStore.byId(userId);
  if (!target) {
    res.status(404).json({ error: { message: 'That account no longer exists.' } });
    return;
  }
  if (target.role === 'admin' || target.role === 'super_admin') {
    res.status(403).json({ error: { message: 'Admin accounts cannot be deleted here.' } });
    return;
  }
  // Removing the file already makes every token of this account fail; this
  // also drops its live sockets.
  userStore.remove(userId);
  notifySessionsRevoked(target.id);
  res.json({ ok: true });
});
