import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUEST_CODE_LIMIT_MESSAGE, GUEST_CODE_MAX_FAILURES, GUEST_CODE_WINDOW_MS, GuestCodeLimiter } from './guest.limiter';

afterEach(() => {
  vi.useRealTimers();
});

function failTimes(limiter: GuestCodeLimiter, n: number, ip: string, device: string | null): void {
  for (let i = 0; i < n; i++) limiter.recordFailure(ip, device);
}

describe('GuestCodeLimiter', () => {
  it('allows 10 failed codes per 15 minutes, then blocks', () => {
    expect(GUEST_CODE_MAX_FAILURES).toBe(10);
    expect(GUEST_CODE_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(GUEST_CODE_LIMIT_MESSAGE).toBe('Too many tries. Wait a few minutes.');
    const limiter = new GuestCodeLimiter();
    failTimes(limiter, 9, '203.0.113.1', 'dev-a');
    expect(limiter.check('203.0.113.1', 'dev-a').allowed).toBe(true);
    limiter.recordFailure('203.0.113.1', 'dev-a');
    const blocked = limiter.check('203.0.113.1', 'dev-a');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.retryAfterMs).toBeLessThanOrEqual(GUEST_CODE_WINDOW_MS);
  });

  it('counts failures only: checking (a successful try) never adds to the count', () => {
    const limiter = new GuestCodeLimiter();
    for (let i = 0; i < 50; i++) expect(limiter.check('203.0.113.2', 'dev-b').allowed).toBe(true);
    failTimes(limiter, 9, '203.0.113.2', 'dev-b');
    for (let i = 0; i < 50; i++) expect(limiter.check('203.0.113.2', 'dev-b').allowed).toBe(true);
  });

  it('blocks per IP, whatever device id the client sends', () => {
    const limiter = new GuestCodeLimiter();
    for (let i = 0; i < 10; i++) limiter.recordFailure('203.0.113.3', `fresh-device-${i}`);
    expect(limiter.check('203.0.113.3', 'yet-another').allowed).toBe(false);
    expect(limiter.check('203.0.113.3', null).allowed).toBe(false);
    // Another address is not affected.
    expect(limiter.check('203.0.113.4', 'yet-another').allowed).toBe(true);
  });

  it('blocks per device, whatever IP it comes from', () => {
    const limiter = new GuestCodeLimiter();
    for (let i = 0; i < 10; i++) limiter.recordFailure(`198.51.100.${i}`, 'roaming');
    expect(limiter.check('198.51.100.200', 'roaming').allowed).toBe(false);
    // Same fresh address, another device: allowed.
    expect(limiter.check('198.51.100.200', 'other').allowed).toBe(true);
  });

  it('without a device id, counts by IP alone', () => {
    const limiter = new GuestCodeLimiter();
    failTimes(limiter, 10, '203.0.113.5', null);
    expect(limiter.check('203.0.113.5', null).allowed).toBe(false);
    expect(limiter.check('203.0.113.6', null).allowed).toBe(true);
  });

  it('resets once the window runs out', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
    const limiter = new GuestCodeLimiter();
    failTimes(limiter, 10, '203.0.113.7', 'dev-c');
    expect(limiter.check('203.0.113.7', 'dev-c').allowed).toBe(false);
    vi.setSystemTime(new Date('2026-12-12T10:14:59Z'));
    expect(limiter.check('203.0.113.7', 'dev-c').allowed).toBe(false);
    vi.setSystemTime(new Date('2026-12-12T10:15:00Z'));
    expect(limiter.check('203.0.113.7', 'dev-c').allowed).toBe(true);
    // A fresh window: 9 more failures still pass.
    failTimes(limiter, 9, '203.0.113.7', 'dev-c');
    expect(limiter.check('203.0.113.7', 'dev-c').allowed).toBe(true);
  });

  it('reports the longer wait when both keys are blocked', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
    const limiter = new GuestCodeLimiter();
    failTimes(limiter, 10, '203.0.113.8', null); // IP window starts at 10:00
    vi.setSystemTime(new Date('2026-12-12T10:05:00Z'));
    failTimes(limiter, 10, '198.51.100.9', 'dev-d'); // device window starts at 10:05
    const both = limiter.check('203.0.113.8', 'dev-d');
    expect(both.allowed).toBe(false);
    expect(both.retryAfterMs).toBe(15 * 60 * 1000);
  });
});
