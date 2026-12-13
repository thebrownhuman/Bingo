import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { dailySecret } from './daily.secret';

describe('dailySecret', () => {
  it('uses BINGO_DAILY_SECRET when set', () => {
    expect(dailySecret({ BINGO_DAILY_SECRET: 'daily-s3cret', JWT_SECRET: 'jwt' })).toBe('daily-s3cret');
  });

  it('else derives one from JWT_SECRET, without exposing it', () => {
    const jwt = 'a-jwt-secret-of-at-least-thirty-two-bytes';
    const secret = dailySecret({ JWT_SECRET: jwt });
    expect(secret).toBe(createHmac('sha256', jwt).update('bingo-daily-seed').digest('hex'));
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).not.toContain(jwt);
    expect(dailySecret({ JWT_SECRET: jwt })).toBe(secret);
    expect(dailySecret({ JWT_SECRET: `${jwt}x` })).not.toBe(secret);
  });

  it('is empty with neither (dev and tests)', () => {
    expect(dailySecret({})).toBe('');
    expect(dailySecret({ BINGO_DAILY_SECRET: '', JWT_SECRET: '' })).toBe('');
  });
});
