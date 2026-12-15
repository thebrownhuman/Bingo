/** Classic token bucket: holds up to `capacity` tokens, refilled continuously at `refillPerSec`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    private readonly now: () => number = Date.now
  ) {
    this.tokens = capacity;
    this.last = now();
  }

  tryTake(): boolean {
    const t = this.now();
    const elapsedSec = Math.max(0, t - this.last) / 1000;
    this.last = t;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Tokens there are now (fractional), without taking one. */
  available(): number {
    const elapsedSec = Math.max(0, this.now() - this.last) / 1000;
    return Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
  }
}

export interface RateLimits {
  /** Burst of socket events a single connection may send. */
  eventBurst: number;
  /** Sustained socket events per second per connection. */
  eventsPerSec: number;
  /** `party:join` attempts an account may make in a burst... */
  joinBurst: number;
  /** ...refilled at this many per minute. Per account, so reconnecting doesn't reset it. */
  joinsPerMin: number;
  /** `party:addBot` / `party:practice` calls an account may make in a burst (enough to fill a room)... */
  botBurst: number;
  /** ...refilled at this many per minute. Per account. */
  botsPerMin: number;
  /** `party:transferHost` / `party:close` calls an account may make in a burst... */
  hostBurst: number;
  /** ...refilled at this many per minute. Per account, so two hosts can't bounce the role (and its notice) back and forth. */
  hostActionsPerMin: number;
}

export const DEFAULT_RATE_LIMITS: Readonly<RateLimits> = {
  eventBurst: 20,
  eventsPerSec: 20,
  joinBurst: 5,
  joinsPerMin: 5,
  botBurst: 8,
  botsPerMin: 16,
  hostBurst: 5,
  hostActionsPerMin: 10,
};

export const RATE_LIMIT_ERROR = 'Too many requests. Slow down.';

/** Limits actually in use; tests change them via `configureRateLimits`. Read when a socket connects. */
export const rateLimits: RateLimits = { ...DEFAULT_RATE_LIMITS };

export function configureRateLimits(overrides: Partial<RateLimits>): void {
  Object.assign(rateLimits, overrides);
}

export function newEventBucket(): TokenBucket {
  return new TokenBucket(rateLimits.eventBurst, rateLimits.eventsPerSec);
}

const joinBuckets = new Map<string, TokenBucket>();

/** Per-account `party:join` limit. */
export function tryTakeJoin(userId: string): boolean {
  let bucket = joinBuckets.get(userId);
  if (!bucket) {
    bucket = new TokenBucket(rateLimits.joinBurst, rateLimits.joinsPerMin / 60);
    joinBuckets.set(userId, bucket);
  }
  return bucket.tryTake();
}

const botBuckets = new Map<string, TokenBucket>();

/** Per-account limit on adding bots and starting practice rooms (each one takes a pool bot). */
export function tryTakeBotAction(userId: string): boolean {
  let bucket = botBuckets.get(userId);
  if (!bucket) {
    bucket = new TokenBucket(rateLimits.botBurst, rateLimits.botsPerMin / 60);
    botBuckets.set(userId, bucket);
  }
  return bucket.tryTake();
}

const hostBuckets = new Map<string, TokenBucket>();

/** Per-account limit on Make host and Close party. */
export function tryTakeHostAction(userId: string): boolean {
  let bucket = hostBuckets.get(userId);
  if (!bucket) {
    bucket = new TokenBucket(rateLimits.hostBurst, rateLimits.hostActionsPerMin / 60);
    hostBuckets.set(userId, bucket);
  }
  return bucket.tryTake();
}

/** Drops every per-account join, bot and host-action bucket (tests, and after the limits change). */
export function resetJoinBuckets(): void {
  joinBuckets.clear();
  botBuckets.clear();
  hostBuckets.clear();
}
