import { Injectable, signal } from '@angular/core';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'bingo-party-theme';
/** Page background per theme (matches --surface in styles.css), used for the theme-color meta. */
const THEME_COLORS = { light: '#faf8ff', dark: '#121212' } as const;

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly mode = signal<ThemeMode>(this.readStoredMode());

  constructor() {
    this.apply(this.mode());
  }

  toggle(): void {
    this.set(this.mode() === 'dark' ? 'light' : 'dark');
  }

  set(mode: ThemeMode): void {
    this.mode.set(mode);
    localStorage.setItem(STORAGE_KEY, mode);
    this.apply(mode);
  }

  private apply(mode: ThemeMode): void {
    document.documentElement.setAttribute('data-theme', mode);
    const lightLink = document.getElementById('light-theme-link') as HTMLLinkElement | null;
    const darkLink = document.getElementById('dark-theme-link') as HTMLLinkElement | null;
    if (lightLink) lightLink.disabled = mode === 'dark';
    if (darkLink) darkLink.disabled = mode !== 'dark';
    // Browser chrome / status bar colour follows the in-app choice, not just the OS setting.
    const color = mode === 'dark' ? THEME_COLORS.dark : THEME_COLORS.light;
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', color));
  }

  private readStoredMode(): ThemeMode {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  }
}
