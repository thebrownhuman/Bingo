/**
 * Password jobs (bcrypt in the worker pool) one IP may have in flight at once.
 * Twice the largest party: a whole party behind one home router or office NAT
 * can sign in together and still have room. PASSWORD_JOBS_PER_IP overrides it.
 */
export const MAX_PASSWORD_JOBS_PER_IP = 16;

export const PASSWORD_JOBS_LIMIT_MESSAGE = 'Too many requests. Slow down.';

/**
 * Caps password checks in flight per client IP. The guess limiter counts
 * failures per username, so a flood of logins under many different usernames
 * from one client got past it and could fill the hasher's whole queue,
 * leaving real users with 503s. With this cap one IP holds at most a few
 * worker-queue places at a time.
 *
 * Behind nginx, req.ip is already the real client (one trusted hop, app.ts).
 */
export class PasswordJobLimiter {
  private readonly inFlight = new Map<string, number>();

  constructor(private readonly max: number = MAX_PASSWORD_JOBS_PER_IP) {}

  /** Takes a slot for `ip`. False when it already has `max` in flight. Pair every true with `release`. */
  tryAcquire(ip: string): boolean {
    const count = this.inFlight.get(ip) ?? 0;
    if (count >= this.max) return false;
    this.inFlight.set(ip, count + 1);
    return true;
  }

  release(ip: string): void {
    const count = this.inFlight.get(ip) ?? 0;
    if (count <= 1) this.inFlight.delete(ip);
    else this.inFlight.set(ip, count - 1);
  }

  /** In flight for `ip` (tests). */
  count(ip: string): number {
    return this.inFlight.get(ip) ?? 0;
  }
}

/** The cap from PASSWORD_JOBS_PER_IP; unset, empty or not a positive integer -> the default. */
export function envCap(value: string | undefined): number {
  const n = Number(value);
  return value !== undefined && Number.isInteger(n) && n > 0 ? n : MAX_PASSWORD_JOBS_PER_IP;
}

export const passwordJobLimiter = new PasswordJobLimiter(envCap(process.env.PASSWORD_JOBS_PER_IP));
