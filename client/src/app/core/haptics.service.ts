import { Injectable, inject, signal } from '@angular/core';
import { BROWSER_WINDOW, readStored, writeStored } from './browser-window';

const VIBRATE_KEY = 'bingo-party-vibrate';

/**
 * Short vibrations for "your turn" and "you won", where the browser has
 * `navigator.vibrate` (Android). iPhone Safari has none, so `supported` is
 * false there and the toggle is hidden. On by default; the choice is kept in
 * localStorage, separate from the sound toggle.
 */
@Injectable({ providedIn: 'root' })
export class HapticsService {
  private readonly browser = inject(BROWSER_WINDOW);

  /** Whether this browser can vibrate at all. */
  readonly supported = typeof this.browser.navigator?.vibrate === 'function';

  private readonly _enabled = signal(readStored(this.browser, VIBRATE_KEY) !== '0');
  /** The player's choice (on unless they turned it off). */
  readonly enabled = this._enabled.asReadonly();

  toggle(): void {
    this.setEnabled(!this._enabled());
  }

  setEnabled(on: boolean): void {
    this._enabled.set(on);
    writeStored(this.browser, VIBRATE_KEY, on ? '1' : '0');
  }

  /** One firm buzz: it's your turn to call. */
  yourTurn(): void {
    this.vibrate([80]);
  }

  /** A little rhythm: you won. */
  win(): void {
    this.vibrate([60, 70, 60, 70, 180]);
  }

  /** One soft beat: one more number would give you BINGO. */
  oneAway(): void {
    this.vibrate([40]);
  }

  /** A tiny tick: three seconds left on your turn. */
  tick(): void {
    this.vibrate([15]);
  }

  private vibrate(pattern: number[]): void {
    if (!this.supported || !this._enabled()) return;
    try {
      this.browser.navigator.vibrate(pattern);
    } catch {
      /* blocked (no user gesture yet) or unsupported: never break the game */
    }
  }
}
