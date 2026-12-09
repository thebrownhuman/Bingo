import { Injectable, signal } from '@angular/core';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'bingo-party-theme';
/** Page background per theme (`--bg` in styles/tokens.css), used for the theme-color meta. */
const THEME_COLORS = { light: '#EFE6D6', dark: '#1A1511' } as const;

/**
 * The theme is `data-theme` on `<html>`. The inline script in index.html sets it before
 * first paint (stored choice, else the OS preference); this service keeps it in sync after.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly mode = signal<ThemeMode>(this.initialMode());

  constructor() {
    this.apply(this.mode());
  }

  toggle(): void {
    this.set(this.mode() === 'dark' ? 'light' : 'dark');
  }

  set(mode: ThemeMode): void {
    this.mode.set(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // private mode / storage full: the choice just isn't remembered
    }
    this.apply(mode);
  }

  private apply(mode: ThemeMode): void {
    document.documentElement.setAttribute('data-theme', mode);
    // Browser chrome / status bar colour follows the in-app choice, not just the OS setting.
    const color = THEME_COLORS[mode];
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', color));
  }

  private initialMode(): ThemeMode {
    const current = document.documentElement.getAttribute('data-theme');
    if (current === 'dark' || current === 'light') return current;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(STORAGE_KEY);
    } catch {
      stored = null;
    }
    if (stored === 'dark' || stored === 'light') return stored;
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
}
