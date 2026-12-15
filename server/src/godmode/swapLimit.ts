/**
 * The swap rate limit (see godMode.ts): SWAP_BURST swaps in a row, then
 * SWAP_PER_SEC a second, per account. Its own module so the suggestions
 * (godSuggest.ts) can size swap plans to what the holder may make now.
 */
import { TokenBucket } from '../socket/rateLimiter';

export const SWAP_BURST = 4;
export const SWAP_PER_SEC = 4;

/** Buckets idle this long are full again, so they can be forgotten. */
const IDLE_FORGET_MS = Math.ceil((SWAP_BURST / SWAP_PER_SEC) * 1_000);
/** Sweep idle buckets once the map holds this many players. */
const SWEEP_AT = 500;

/** Per-account swap buckets, keyed by user id so a reconnect doesn't refill them. */
export class SwapLimiter {
  private readonly buckets = new Map<string, { bucket: TokenBucket; lastAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  tryTake(userId: string): boolean {
    const at = this.now();
    let entry = this.buckets.get(userId);
    if (!entry) {
      if (this.buckets.size >= SWEEP_AT) this.sweep(at);
      entry = { bucket: new TokenBucket(SWAP_BURST, SWAP_PER_SEC, this.now), lastAt: at };
      this.buckets.set(userId, entry);
    }
    entry.lastAt = at;
    return entry.bucket.tryTake();
  }

  /** Swaps this account may make right now (fractional; SWAP_BURST for one never seen). Takes nothing. */
  available(userId: string): number {
    return this.buckets.get(userId)?.bucket.available() ?? SWAP_BURST;
  }

  clear(): void {
    this.buckets.clear();
  }

  private sweep(at: number): void {
    for (const [userId, entry] of this.buckets) {
      if (at - entry.lastAt >= IDLE_FORGET_MS) this.buckets.delete(userId);
    }
  }
}

export const swapLimiter = new SwapLimiter();
/** Suggestion toggles get their own buckets, at the swap rate: each one recomputes. */
export const suggestToggleLimiter = new SwapLimiter();

