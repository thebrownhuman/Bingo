import { describe, expect, it } from 'vitest';
import { PasswordJobLimiter } from './passwordJobLimiter';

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
