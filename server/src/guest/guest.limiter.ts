import { LoginRateLimiter, type RateLimitCheck } from '../auth/loginRateLimiter';

/** What a blocked room-code guesser is told (429). */
export const GUEST_CODE_LIMIT_MESSAGE = 'Too many tries. Wait a few minutes.';

/** Failed room-code tries allowed per key inside one window. */
export const GUEST_CODE_MAX_FAILURES = 10;
export const GUEST_CODE_WINDOW_MS = 15 * 60 * 1000;

/** Bucket names inside the shared limiter; the IP and the device each get their own count. */
const BY_IP = 'guest-code-ip';
const BY_DEVICE = 'guest-code-device';
const ANY_IP = '*';

/**
 * Room codes are short (32^4), so guessing them is the risk on the
 * signed-out guest path. This limiter counts only failed room-code tries
 * (unknown, closed, started, full or malformed code), keyed by client IP and,
 * separately, by the browser's device id when it sends one: 10 failures on
 * either key inside 15 minutes block that key until its window runs out.
 *
 * A successful try neither counts nor clears earlier failures: clearing would
 * let a guesser reset their count by joining a room they already know. So a
 * whole party of guests behind one home Wi-Fi gets in, however many seats it
 * fills, while a guesser behind it is still stopped. The device id is chosen
 * by the client, so the IP key is the real guard; the device key stops one
 * browser from hopping networks to keep guessing.
 *
 * In-memory, like the login limiter; fine for this single-instance server.
 */
export class GuestCodeLimiter {
  private readonly limiter: LoginRateLimiter;

  constructor(maxFailures = GUEST_CODE_MAX_FAILURES, windowMs = GUEST_CODE_WINDOW_MS) {
    this.limiter = new LoginRateLimiter({ maxAttempts: maxFailures, windowMs });
  }

  /** Blocked when the IP or the device is; the longer wait wins. */
  check(ip: string, device: string | null): RateLimitCheck {
    const checks = [this.limiter.check(ip, BY_IP)];
    if (device !== null) checks.push(this.limiter.check(ANY_IP, `${BY_DEVICE}:${device}`));
    const blocked = checks.filter((c) => !c.allowed);
    if (blocked.length === 0) return { allowed: true, retryAfterMs: 0 };
    return { allowed: false, retryAfterMs: Math.max(...blocked.map((c) => c.retryAfterMs)) };
  }

  /** One failed room-code try, against the IP and the device. */
  recordFailure(ip: string, device: string | null): void {
    this.limiter.recordFailure(ip, BY_IP);
    if (device !== null) this.limiter.recordFailure(ANY_IP, `${BY_DEVICE}:${device}`);
  }
}

/** The server's one guest room-code limiter, shared by every route that looks up a room for a signed-out visitor. */
export const guestCodeLimiter = new GuestCodeLimiter();
