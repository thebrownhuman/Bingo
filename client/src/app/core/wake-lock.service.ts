import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { BROWSER_WINDOW } from './browser-window';

/** The bits of the Screen Wake Lock API this service uses. */
interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/**
 * Keeps the phone's screen on while a game is in progress (Screen Wake Lock
 * API), where the browser supports it. The browser drops the lock whenever
 * the page is hidden, so it is asked for again when the page comes back.
 * If the browser refuses (battery saver, policy), the screen just sleeps as usual.
 */
@Injectable({ providedIn: 'root' })
export class WakeLockService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly wakeLock = (this.browser.navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;

  /** Whether this browser has the Screen Wake Lock API. */
  readonly supported = typeof this.wakeLock?.request === 'function';

  private readonly _active = signal(false);
  /** True while the screen is actually being held on. */
  readonly active = this._active.asReadonly();

  private wanted = false;
  private sentinel: WakeLockSentinelLike | null = null;
  private requesting = false;

  constructor() {
    if (!this.supported) return;
    const doc = this.browser.document;
    const onVisibility = () => {
      if (doc.visibilityState === 'visible') void this.acquire();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => doc.removeEventListener('visibilitychange', onVisibility));
  }

  /** Keep the screen on (`true`) or let it sleep again (`false`). */
  hold(wanted: boolean): void {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    if (wanted) void this.acquire();
    else this.release();
  }

  private async acquire(): Promise<void> {
    if (!this.supported || !this.wanted || this.sentinel || this.requesting) return;
    if (this.browser.document.visibilityState !== 'visible') return;
    this.requesting = true;
    try {
      const sentinel = await this.wakeLock!.request('screen');
      if (!this.wanted) {
        // The game ended while we were asking.
        void sentinel.release().catch(() => undefined);
        return;
      }
      this.sentinel = sentinel;
      this._active.set(true);
      sentinel.addEventListener('release', () => {
        if (this.sentinel !== sentinel) return;
        this.sentinel = null;
        this._active.set(false);
      });
    } catch {
      /* refused (battery saver, page hidden, policy): the screen sleeps as usual */
    } finally {
      this.requesting = false;
    }
  }

  private release(): void {
    const sentinel = this.sentinel;
    this.sentinel = null;
    this._active.set(false);
    if (sentinel && !sentinel.released) void sentinel.release().catch(() => undefined);
  }
}
