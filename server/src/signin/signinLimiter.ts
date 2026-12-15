import { Response } from 'express';
import { LoginRateLimiter } from '../auth/loginRateLimiter';

/** A positive integer from env, or the fallback. */
function envLimit(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/**
 * Begins per IP: every passkey challenge and Google redirect handed out
 * counts, whether it is used or not. 120 per 10 minutes leaves room for a
 * houseful of phones behind one router opening the login page (each view
 * asks for one challenge, for passkey autofill) while capping a flood.
 * SIGN_IN_BEGINS_PER_IP raises it for the e2e run, where every browser is 127.0.0.1.
 */
export const signInBeginLimiter = new LoginRateLimiter({
  maxAttempts: envLimit(process.env.SIGN_IN_BEGINS_PER_IP, 120),
  windowMs: 10 * 60 * 1000,
});

/**
 * Failed passkey or Google sign-ins per IP: 10 per 15 minutes, the same
 * budget the password limiter gives one IP per username. A passkey can't be
 * guessed, so this is about stopping someone hammering the verify step with
 * junk, not about guessing.
 */
export const signInFailureLimiter = new LoginRateLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000 });

/** Same key for every new method: these limiters count per IP, not per username. */
export type SignInMethod = 'passkey' | 'google';

function refuse(res: Response, retryAfterMs: number): void {
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  res.status(429).json({ error: { message: LoginRateLimiter.message(retryAfterMs) } });
}

/** Counts a begin (challenge or redirect) for this IP; answers 429 and returns false when over the cap. */
export function allowBegin(res: Response, ip: string): boolean {
  const check = signInBeginLimiter.check(ip, 'begin');
  if (!check.allowed) {
    refuse(res, check.retryAfterMs);
    return false;
  }
  signInBeginLimiter.recordFailure(ip, 'begin');
  return true;
}

/** Answers 429 and returns false when this IP has failed too many sign-ins with `method`. */
export function allowAttempt(res: Response, ip: string, method: SignInMethod): boolean {
  const check = signInFailureLimiter.check(ip, method);
  if (check.allowed) return true;
  refuse(res, check.retryAfterMs);
  return false;
}

export function recordSignInFailure(ip: string, method: SignInMethod): void {
  signInFailureLimiter.recordFailure(ip, method);
}
