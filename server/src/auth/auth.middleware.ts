import { NextFunction, Request, Response } from 'express';
import { authService, TokenPayload } from './auth.service';

export interface AuthedRequest extends Request {
  user?: TokenPayload;
  /** The tokenVersion the request's token was checked against. */
  tokenVersion?: number;
  /** The bearer token itself, e.g. to re-issue one of the same lifetime. */
  authToken?: string;
}

/** Machine-readable code on a 401 for a token that was valid but has been revoked (password changed, account removed). */
export const SESSION_REVOKED_CODE = 'session_revoked';

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  if (!token) {
    res.status(401).json({ error: { message: 'Sign in required.' } });
    return;
  }
  const result = authService.authenticate(token);
  if (!result.ok) {
    if (result.reason === 'revoked') {
      res.status(401).json({ error: { message: 'You were signed out. Sign in again.', code: SESSION_REVOKED_CODE } });
    } else {
      res.status(401).json({ error: { message: 'Your session expired. Sign in again.' } });
    }
    return;
  }
  req.user = result.user;
  req.tokenVersion = result.tokenVersion;
  req.authToken = token;
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.user?.role !== 'admin' && req.user?.role !== 'super_admin') {
      res.status(403).json({ error: { message: 'Only an admin can do that.' } });
      return;
    }
    next();
  });
}
