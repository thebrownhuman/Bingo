import { avatarPhotos } from '../profile/avatar.photos';
import { Router } from 'express';
import { randomUUID } from 'crypto';
import { requireAdmin, AuthedRequest } from '../auth/auth.middleware';
import { AccountSaveRefused, userStore } from '../db/userStore';
import { User, isAdminTier } from '../types';
import { isValidUsername, USERNAME_RULE_MESSAGE } from '../db/username';
import { newPasswordError } from '../auth/passwordRules';
import { notifySessionsRevoked } from '../auth/sessionRevocation';
import { notifyGodModeGranted } from '../godmode/godModeGrants';
import { asyncRoute } from '../auth/asyncRoute';
import { passwordHasher } from '../auth/passwordHasher';

const DISPLAY_NAME_MAX = 40;

export const adminRouter = Router();

function toPublicUser(user: User) {
  // `godMode` is the admin grant only; admin-tier accounts have the power regardless.
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role, godMode: user.godMode === true };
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
      passwordHash: await passwordHasher.hash(String(password)),
      displayName: cleanDisplayName,
      role: 'player',
      tokenVersion: 0,
      // The admin picked this password, so the player picks their own on first sign-in.
      mustChangePassword: true,
      games: [],
    };
    try {
      await userStore.upsert(user);
    } catch (err) {
      // Another create of this name landed while this one was hashing.
      if (!(err instanceof AccountSaveRefused && err.reason === 'username_taken')) throw err;
      res.status(409).json({ error: { message: 'That username is already taken.' } });
      return;
    }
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
    target.passwordHash = await passwordHasher.hash(String(newPassword));
    target.mustChangePassword = true;
    try {
      // The bump comes from the version stored when the save runs, so a password change the player made meanwhile is signed out too.
      await userStore.upsert(target, { revokeSessions: true });
    } catch (err) {
      // Deleted while the new password was hashing: it stays deleted.
      if (!(err instanceof AccountSaveRefused && err.reason === 'account_gone')) throw err;
      res.status(404).json({ error: { message: 'That account no longer exists.' } });
      return;
    }
    // A reset is a fresh start for the account's sign-in: passkeys and a linked
    // Google account go too, so whoever may have added one loses that way in.
    const cleared = await userStore.updateSignIn(target.id, (methods) => {
      const had = methods.passkeys.length > 0 || methods.google !== undefined;
      methods.passkeys = [];
      methods.google = undefined;
      return had;
    });
    if (cleared) console.log(`[auth] passkeys and Google link cleared by password reset user=${JSON.stringify(target.username)}`);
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
  if (target.avatar?.photo) avatarPhotos.remove(target.id, target.avatar.photo);
  notifySessionsRevoked(target.id);
  res.json({ ok: true });
});

/**
 * Grants or revokes the in-game swap power ("God mode") for a player account.
 * Admin-tier accounts always have it, so they can't be changed here. Takes
 * effect at once: every swap reads the flag from the store, and a player
 * already in a game is sent a fresh state of their own (only they get it), so
 * the in-game menu appears or goes away without waiting for the next call.
 *   POST `{ userId, on }`  ->  `{ ok: true, godMode }`
 */
adminRouter.post(
  '/users/god-mode',
  requireAdmin,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const { userId, on } = req.body ?? {};
    if (typeof userId !== 'string' || !userId || typeof on !== 'boolean') {
      res.status(400).json({ error: { message: 'Missing userId or on.' } });
      return;
    }
    // A password change saved between the read and this save would be undone
    // by it, so the save only lands on the version read, re-reading if not.
    for (let attempt = 0; attempt < 3; attempt++) {
      // Guests, bots and deleted accounts have no stored account.
      const target = userStore.byId(userId);
      if (!target) {
        res.status(404).json({ error: { message: 'That account no longer exists.' } });
        return;
      }
      if (isAdminTier(target.role)) {
        res.status(403).json({ error: { message: 'Admin accounts always have this.' } });
        return;
      }
      if (on) target.godMode = true;
      else delete target.godMode;
      try {
        await userStore.upsert(target, { expectTokenVersion: target.tokenVersion });
        notifyGodModeGranted(target.id, on);
        res.json({ ok: true, godMode: on });
        return;
      } catch (err) {
        if (!(err instanceof AccountSaveRefused)) throw err;
        if (err.reason === 'account_changed') continue;
        res.status(404).json({ error: { message: 'That account no longer exists.' } });
        return;
      }
    }
    res.status(409).json({ error: { message: 'That account just changed. Try again.' } });
  })
);
