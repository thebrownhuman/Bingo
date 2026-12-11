import { describe, expect, it } from 'vitest';
import { MAX_PASSWORD_JOBS_PER_IP, PasswordJobLimiter, envCap } from './passwordJobLimiter';

describe('PasswordJobLimiter', () => {
  it('allows up to the cap per IP, independently per IP, and frees slots on release', () => {
    const limiter = new PasswordJobLimiter(2);
    expect(limiter.tryAcquire('a')).toBe(true);
    expect(limiter.tryAcquire('a')).toBe(true);
    expect(limiter.tryAcquire('a')).toBe(false);
    expect(limiter.tryAcquire('b')).toBe(true);
    limiter.release('a');
    expect(limiter.count('a')).toBe(1);
    expect(limiter.tryAcquire('a')).toBe(true);
    limiter.release('a');
    limiter.release('a');
    expect(limiter.count('a')).toBe(0);
    // An extra release never goes negative or opens extra slots.
    limiter.release('a');
    expect(limiter.tryAcquire('a')).toBe(true);
    expect(limiter.tryAcquire('a')).toBe(true);
    expect(limiter.tryAcquire('a')).toBe(false);
  });
});

describe('envCap (PASSWORD_JOBS_PER_IP)', () => {
  it('uses a positive integer and falls back to the default when unset, empty (compose passes "") or invalid', () => {
    expect(envCap('4')).toBe(4);
    for (const value of [undefined, '', ' ', '0', '-3', '2.5', 'lots']) expect(envCap(value)).toBe(MAX_PASSWORD_JOBS_PER_IP);
  });
});
