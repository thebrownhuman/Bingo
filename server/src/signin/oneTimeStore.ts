import { randomBytes } from 'crypto';

/** A random handle for an entry: 32 bytes, base64url. Unguessable, so it can travel in a URL or a request body. */
export function randomHandle(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * In-memory, single-use, short-lived entries keyed by a random handle: the
 * WebAuthn challenges and the Google sign-in flows. `take` removes the entry
 * as it returns it, so a handle never works twice, and an expired entry is
 * gone. Size-capped so a flood of "begin" calls can't eat the memory: when
 * full, expired entries are pruned and, if it is still full, `put` refuses.
 * Process-local, which suits this single-instance server; a restart simply
 * fails attempts in flight (the player tries again).
 */
export class OneTimeStore<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now
  ) {}

  /** Stores `value` under a new random handle, or returns null when the store is full. */
  put(value: T, handle: string = randomHandle()): string | null {
    if (this.entries.size >= this.maxEntries) this.prune();
    if (this.entries.size >= this.maxEntries) return null;
    this.entries.set(handle, { value, expiresAt: this.now() + this.ttlMs });
    return handle;
  }

  /** Removes and returns the entry, or undefined when it never existed, was taken, or expired. */
  take(handle: unknown): T | undefined {
    if (typeof handle !== 'string' || handle.length > 100) return undefined;
    const entry = this.entries.get(handle);
    if (!entry) return undefined;
    this.entries.delete(handle);
    return entry.expiresAt > this.now() ? entry.value : undefined;
  }

  prune(): void {
    const now = this.now();
    for (const [handle, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(handle);
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
