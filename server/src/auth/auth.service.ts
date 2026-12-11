import bcrypt from 'bcryptjs';
import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import { userStore } from '../db/userStore';
import { BCRYPT_ROUNDS, passwordHasher } from './passwordHasher';
import { isValidUsername } from '../db/username';
import { User } from '../types';

const DEV_JWT_SECRET = 'bingo-party-local-dev-secret-not-for-production';
/** HS256 wants a key at least as long as its 256-bit output. */
export const MIN_JWT_SECRET_BYTES = 32;
const JWT_ALGORITHM = 'HS256';

/**
 * The hardcoded fallback is only for local dev. In production a missing or
 * short JWT_SECRET would let anyone who has read this repo (or can brute-force
 * a short key) forge tokens, so refuse to start instead.
 */
export function resolveJwtSecret(
  env: { JWT_SECRET?: string; NODE_ENV?: string },
  warn: (message: string) => void = console.warn
): string {
  const production = env.NODE_ENV === 'production';
  if (env.JWT_SECRET) {
    if (Buffer.byteLength(env.JWT_SECRET, 'utf8') < MIN_JWT_SECRET_BYTES) {
      const message = `JWT_SECRET is shorter than ${MIN_JWT_SECRET_BYTES} bytes. Generate one with: openssl rand -base64 48`;
      if (production) throw new Error(`${message}. Refusing to start in production.`);
      warn(`[auth] ${message}`);
    }
    return env.JWT_SECRET;
  }
  if (production) {
    throw new Error(
      'JWT_SECRET is not set. Refusing to start in production with the built-in dev secret — set a strong JWT_SECRET.'
    );
  }
  return DEV_JWT_SECRET;
}

const JWT_SECRET = resolveJwtSecret(process.env);

/**
 * A separate signing key for another kind of token (guest passes), derived
 * from JWT_SECRET with HMAC-SHA256 and a fixed label. Tokens signed with it
 * never verify as account tokens and the other way round, so a guest pass
 * can't be passed off as an account session even if a claim check were missed.
 */
export function derivedTokenKey(label: string): Buffer {
  return createHmac('sha256', JWT_SECRET).update(`bingo-party/${label}`).digest();
}
export const TOKEN_EXPIRY_SECONDS = 60 * 60 * 12; // 12 hours, more than enough for a play session
/** "Remember me on this device": a longer-lived token instead of storing the password. */
export const REMEMBER_TOKEN_EXPIRY_SECONDS = 60 * 60 * 24 * 30; // 30 days

/**
 * bcrypt hash of a throwaway password, compared against when the username
 * doesn't exist so a miss costs the same time as a wrong password and login
 * timing doesn't reveal which usernames are real. Same cost factor (10) as
 * real hashes. Made once at startup, so on the main thread.
 */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('timing-equaliser-not-a-real-password', BCRYPT_ROUNDS);

/** What goes inside a token. Role and display name are deliberately left out: they are read from the store on every request. */
export interface TokenClaims {
  userId: string;
  username: string;
  /** The user's tokenVersion when this token was issued. Tokens from before it existed carry none, which counts as 0. */
  tv?: number;
}

/** The signed-in user as seen by routes and sockets, loaded fresh from the store. */
export interface TokenPayload {
  userId: string;
  username: string;
  displayName: string;
  role: User['role'];
  /** While true the account may only change its password (see requireAuth and the socket handshake). */
  mustChangePassword: boolean;
}

export type AuthResult =
  | { ok: true; user: TokenPayload; tokenVersion: number }
  | { ok: false; reason: 'invalid' | 'revoked' };

export interface LoginResult {
  token: string;
  user: TokenPayload;
}

/** The account as the client sees it (login and change-password responses). */
function publicUser(user: User): TokenPayload {
  return {
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    mustChangePassword: user.mustChangePassword === true,
  };
}

export const authService = {
  publicUser,

  /**
   * Checks a username and password. Always runs exactly one bcrypt compare,
   * against a dummy hash when there is no such user, so timing is the same
   * either way.
   */
  async login(username: string, password: string, remember = false): Promise<LoginResult | null> {
    const user = isValidUsername(username) ? userStore.byUsername(username) : undefined;
    const hash = user && typeof user.passwordHash === 'string' ? user.passwordHash : undefined;
    const valid = await passwordHasher.compare(password, hash ?? DUMMY_PASSWORD_HASH);
    if (!user || !hash || !valid) return null;
    return { token: this.issueToken(user, remember), user: publicUser(user) };
  },

  /** Signs a token for `user` at its current tokenVersion. */
  issueToken(user: User, remember = false): string {
    const claims: TokenClaims = { userId: user.id, username: user.username, tv: user.tokenVersion ?? 0 };
    const expiresIn = remember ? REMEMBER_TOKEN_EXPIRY_SECONDS : TOKEN_EXPIRY_SECONDS;
    return jwt.sign(claims, JWT_SECRET, { expiresIn, algorithm: JWT_ALGORITHM });
  },

  /** Whether a (verified) token was issued with the long "remember me" lifetime. */
  isRememberToken(token: string): boolean {
    const decoded = jwt.decode(token) as { iat?: number; exp?: number } | null;
    return typeof decoded?.iat === 'number' && typeof decoded?.exp === 'number' && decoded.exp - decoded.iat > TOKEN_EXPIRY_SECONDS;
  },

  /** Signature + expiry check only. Use `authenticate` to also check the token against the store. */
  verify(token: string): TokenClaims | null {
    try {
      const decoded = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
      if (!decoded || typeof decoded !== 'object') return null;
      const { userId, username, tv, typ } = decoded as Record<string, unknown>;
      // Account tokens carry no `typ`; anything that does is some other kind of token.
      if (typ !== undefined) return null;
      if (typeof userId !== 'string' || typeof username !== 'string') return null;
      if (tv !== undefined && typeof tv !== 'number') return null;
      return { userId, username, tv };
    } catch {
      return null;
    }
  },

  /**
   * Verifies the token, then loads its user. Refuses ("revoked") when the
   * account is gone or its tokenVersion has moved on since the token was
   * issued (password changed or reset).
   */
  authenticate(token: string): AuthResult {
    const claims = this.verify(token);
    if (!claims) return { ok: false, reason: 'invalid' };
    const user = isValidUsername(claims.username) ? userStore.byUsername(claims.username) : undefined;
    if (!user || user.id !== claims.userId) return { ok: false, reason: 'revoked' };
    const current = user.tokenVersion ?? 0;
    if ((claims.tv ?? 0) !== current) return { ok: false, reason: 'revoked' };
    return { ok: true, user: publicUser(user), tokenVersion: current };
  },
};
