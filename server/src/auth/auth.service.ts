import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { userStore } from '../db/userStore';
import { isValidUsername } from '../db/username';
import { User } from '../types';

const DEV_JWT_SECRET = 'bingo-party-local-dev-secret';

/**
 * The hardcoded fallback is only for local dev. In production a missing
 * JWT_SECRET would let anyone who has read this repo forge admin tokens, so
 * refuse to start instead.
 */
export function resolveJwtSecret(env: { JWT_SECRET?: string; NODE_ENV?: string }): string {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET is not set. Refusing to start in production with the built-in dev secret — set a strong JWT_SECRET.'
    );
  }
  return DEV_JWT_SECRET;
}

const JWT_SECRET = resolveJwtSecret(process.env);
export const TOKEN_EXPIRY_SECONDS = 60 * 60 * 12; // 12 hours, more than enough for a play session
/** "Remember me on this device": a longer-lived token instead of storing the password. */
export const REMEMBER_TOKEN_EXPIRY_SECONDS = 60 * 60 * 24 * 30; // 30 days

export interface TokenPayload {
  userId: string;
  username: string;
  displayName: string;
  role: User['role'];
}

export const authService = {
  login(username: string, password: string, remember = false): { token: string; user: TokenPayload } | null {
    if (!isValidUsername(username)) {
      return null;
    }
    const user = userStore.byUsername(username);
    if (!user || typeof user.passwordHash !== 'string') {
      return null;
    }
    const valid = bcrypt.compareSync(password, user.passwordHash);
    if (!valid) {
      return null;
    }
    const payload: TokenPayload = {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    };
    const expiresIn = remember ? REMEMBER_TOKEN_EXPIRY_SECONDS : TOKEN_EXPIRY_SECONDS;
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn });
    return { token, user: payload };
  },
  verify(token: string): TokenPayload | null {
    try {
      return jwt.verify(token, JWT_SECRET) as TokenPayload;
    } catch {
      return null;
    }
  },
};
