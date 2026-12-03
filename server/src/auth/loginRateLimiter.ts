export interface LoginRateLimiterOptions {
  /** Failed attempts allowed per (ip, username) inside one window. */
  maxAttempts: number;
  windowMs: number;
}

export interface RateLimitCheck {
  allowed: boolean;
  /** Only meaningful when blocked: how long until the window resets. */
  retryAfterMs: number;
}

interface Entry {
  failures: number;
  windowStartedAt: number;
}

/**
 * Small in-memory limiter for failed logins, keyed by client IP + username.
 * The window starts at the first failure; once `maxAttempts` failures pile up
 * inside it, further attempts are refused until the window runs out. A
 * successful login clears the entry. State lives in this process only, which
 * is fine for this single-instance server.
 */
export class LoginRateLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly options: LoginRateLimiterOptions) {}

  static message(retryAfterMs: number): string {
    const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
    return `Too many attempts, try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  }

  check(ip: string, username: string): RateLimitCheck {
    const entry = this.liveEntry(this.key(ip, username));
    if (!entry || entry.failures < this.options.maxAttempts) {
      return { allowed: true, retryAfterMs: 0 };
    }
    return { allowed: false, retryAfterMs: entry.windowStartedAt + this.options.windowMs - Date.now() };
  }

  recordFailure(ip: string, username: string): void {
    if (this.entries.size > 10_000) this.prune();
    const key = this.key(ip, username);
    const entry = this.liveEntry(key);
    if (entry) {
      entry.failures += 1;
    } else {
      this.entries.set(key, { failures: 1, windowStartedAt: Date.now() });
    }
  }

  reset(ip: string, username: string): void {
    this.entries.delete(this.key(ip, username));
  }

  /** Drops every entry whose window has run out. */
  prune(): void {
    for (const [key, entry] of this.entries) {
      if (this.isExpired(entry)) this.entries.delete(key);
    }
  }

  size(): number {
    return this.entries.size;
  }

  private key(ip: string, username: string): string {
    return `${ip}|${username.toLowerCase()}`;
  }

  private liveEntry(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry && this.isExpired(entry)) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private isExpired(entry: Entry): boolean {
    return Date.now() >= entry.windowStartedAt + this.options.windowMs;
  }
}

/** Shared limiter for POST /api/auth/login: 10 failures per IP+username per 15 minutes. */
export const loginRateLimiter = new LoginRateLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000 });
