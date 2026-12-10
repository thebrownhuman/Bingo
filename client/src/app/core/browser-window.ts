import { InjectionToken } from '@angular/core';

/**
 * The page's `window`, injected so specs can hand the phone-feature services
 * (install prompt, haptics, wake lock, network, updates) a fake one with
 * whatever navigator, matchMedia, storage and events they need.
 */
export const BROWSER_WINDOW = new InjectionToken<Window>('BROWSER_WINDOW', {
  providedIn: 'root',
  factory: () => window,
});

/** localStorage read that never throws (private mode, storage disabled). */
export function readStored(win: Window, key: string): string | null {
  try {
    return win.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** localStorage write that never throws; the in-memory value still applies. */
export function writeStored(win: Window, key: string, value: string): void {
  try {
    win.localStorage.setItem(key, value);
  } catch {
    /* storage disabled: keep the in-memory value */
  }
}
