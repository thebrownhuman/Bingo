import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { BROWSER_WINDOW } from './browser-window';

/**
 * Whether the device has a network at all (`navigator.onLine` and its
 * online/offline events). It can say "online" on a network with no way
 * out, so the socket's own reconnecting state still matters; this one just
 * lets the app say "you're offline" instead of a vague error.
 */
@Injectable({ providedIn: 'root' })
export class NetworkService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly _online = signal(this.browser.navigator?.onLine !== false);
  readonly online = this._online.asReadonly();

  constructor() {
    const win = this.browser;
    const update = () => this._online.set(win.navigator.onLine !== false);
    win.addEventListener('online', update);
    win.addEventListener('offline', update);
    inject(DestroyRef).onDestroy(() => {
      win.removeEventListener('online', update);
      win.removeEventListener('offline', update);
    });
  }
}
