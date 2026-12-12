import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RATE_LIMITS, TokenBucket, configureRateLimits, resetJoinBuckets, tryTakeJoin } from './rateLimiter';

describe('#16: TokenBucket', () => {
  it('allows a burst up to capacity, then refills over time', () => {
    let now = 0;
    const bucket = new TokenBucket(3, 2, () => now);
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([true, true, true, false]);
    now += 499;
    expect(bucket.tryTake()).toBe(false);
    now += 1;
    expect(bucket.tryTake()).toBe(true);
    now += 10_000;
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([true, true, true, false]);
  });

  it('defaults: 20 events/sec burst, 5 joins/min, 16 bot actions/min (burst 8) and 10 host actions/min (burst 5) per account', () => {
    expect(DEFAULT_RATE_LIMITS).toEqual({ eventBurst: 20, eventsPerSec: 20, joinBurst: 5, joinsPerMin: 5, botBurst: 8, botsPerMin: 16, hostBurst: 5, hostActionsPerMin: 10 });
  });
});

describe('#16: per-account join limit', () => {
  afterEach(() => {
    configureRateLimits(DEFAULT_RATE_LIMITS);
    resetJoinBuckets();
  });

  it('allows 5 joins then refuses, per user', () => {
    resetJoinBuckets();
    const results = Array.from({ length: 6 }, () => tryTakeJoin('joiner'));
    expect(results).toEqual([true, true, true, true, true, false]);
    expect(tryTakeJoin('someone-else')).toBe(true);
  });
});
