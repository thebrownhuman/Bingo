import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginRateLimiter } from './loginRateLimiter';

const WINDOW = 15 * 60 * 1000;

describe('LoginRateLimiter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('allows up to the max failed attempts, then blocks', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 3, windowMs: WINDOW });
    for (let i = 0; i < 3; i++) {
      expect(limiter.check('1.2.3.4', 'alice').allowed).toBe(true);
      limiter.recordFailure('1.2.3.4', 'alice');
    }
    const blocked = limiter.check('1.2.3.4', 'alice');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.retryAfterMs).toBeLessThanOrEqual(WINDOW);
  });

  it('keys by ip and case-insensitive username', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 1, windowMs: WINDOW });
    limiter.recordFailure('1.2.3.4', 'Alice');
    expect(limiter.check('1.2.3.4', 'alice').allowed).toBe(false);
    expect(limiter.check('5.6.7.8', 'alice').allowed).toBe(true);
    expect(limiter.check('1.2.3.4', 'bob').allowed).toBe(true);
  });

  it('unblocks after the window passes', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 2, windowMs: WINDOW });
    limiter.recordFailure('ip', 'u');
    limiter.recordFailure('ip', 'u');
    expect(limiter.check('ip', 'u').allowed).toBe(false);
    vi.advanceTimersByTime(WINDOW - 1);
    expect(limiter.check('ip', 'u').allowed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(limiter.check('ip', 'u').allowed).toBe(true);
  });

  it('reports remaining time that shrinks as time passes', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 1, windowMs: WINDOW });
    limiter.recordFailure('ip', 'u');
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(limiter.check('ip', 'u').retryAfterMs).toBe(10 * 60 * 1000);
  });

  it('resets on success', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 2, windowMs: WINDOW });
    limiter.recordFailure('ip', 'u');
    limiter.reset('ip', 'u');
    limiter.recordFailure('ip', 'u');
    expect(limiter.check('ip', 'u').allowed).toBe(true);
  });

  it('prunes expired entries so memory does not grow without bound', () => {
    const limiter = new LoginRateLimiter({ maxAttempts: 10, windowMs: WINDOW });
    for (let i = 0; i < 100; i++) limiter.recordFailure(`ip${i}`, 'u');
    expect(limiter.size()).toBe(100);
    vi.advanceTimersByTime(WINDOW);
    limiter.prune();
    expect(limiter.size()).toBe(0);
  });

  it('formats a friendly message in whole minutes (rounded up)', () => {
    expect(LoginRateLimiter.message(60_001)).toBe('Too many attempts, try again in 2 minutes.');
    expect(LoginRateLimiter.message(30_000)).toBe('Too many attempts, try again in 1 minute.');
  });
});
