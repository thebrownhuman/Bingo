import { NextFunction, Request, Response } from 'express';
import { authService, TokenPayload } from './auth.service';
import { guestTokens } from '../guest/guest.token';
import { isAdminTier } from '../types';

export interface AuthedRequest extends Request {
  user?: TokenPayload;
  /** The tokenVersion the request's token was checked against. */
  tokenVersion?: number;
  /** The bearer token itself, e.g. to re-issue one of the same lifetime. */
  authToken?: string;
}

/** Machine-readable code on a 401 for a token that was valid but has been revoked (password changed, account removed). */
export const SESSION_REVOKED_CODE = 'session_revoked';

/** Message and code on the 403 (and the refused socket handshake) while the account must change its password first. */
export const PASSWORD_CHANGE_REQUIRED_MESSAGE = 'Password change required.';
export const PASSWORD_CHANGE_REQUIRED_CODE = 'password_change_required';

/** Message and code on the 403 for a guest pass: no REST route takes one (guests only play, over the socket). */
export const GUEST_FORBIDDEN_MESSAGE = "Guests can't do that. Sign in with an account.";
export const GUEST_FORBIDDEN_CODE = 'guest_forbidden';

/** Checks the bearer token and fills in `req.user`. Sends the 401 and returns false when it is missing or refused. */
function authenticateRequest(req: AuthedRequest, res: Response): boolean {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  if (!token) {
    res.status(401).json({ error: { message: 'Sign in required.' } });
    return false;
  }
  const result = authService.authenticate(token);
  if (!result.ok) {
    // A guest pass never authenticates as an account (separate key and type),
    // so every route below refuses it. Say so plainly rather than "expired",
    // and with a 403 so the client doesn't treat it as a dead session.
    if (guestTokens.verify(token)) {
      res.status(403).json({ error: { message: GUEST_FORBIDDEN_MESSAGE, code: GUEST_FORBIDDEN_CODE } });
      return false;
    }
    if (result.reason === 'revoked') {
      res.status(401).json({ error: { message: 'You were signed out. Sign in again.', code: SESSION_REVOKED_CODE } });
    } else {
      res.status(401).json({ error: { message: 'Your session expired. Sign in again.' } });
    }
    return false;
  }
  req.user = result.user;
  req.tokenVersion = result.tokenVersion;
  req.authToken = token;
  return true;
}

/**
 * Any signed-in account. An account that must change its password first is
 * refused with a 403 here, so every route is closed to it by default; the
 * few that stay open use `requireAuthAllowingPasswordChange`.
 */
export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!authenticateRequest(req, res)) return;
  if (req.user!.mustChangePassword) {
    res.status(403).json({ error: { message: PASSWORD_CHANGE_REQUIRED_MESSAGE, code: PASSWORD_CHANGE_REQUIRED_CODE } });
    return;
  }
  next();
}

/** Like `requireAuth`, but also lets in an account that must change its password. Only for the change itself and reading your own session. */
export function requireAuthAllowingPasswordChange(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (authenticateRequest(req, res)) next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!isAdminTier(req.user?.role)) {
      res.status(403).json({ error: { message: 'Only an admin can do that.' } });
      return;
    }
    next();
  });
}
