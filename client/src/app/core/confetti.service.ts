import { Injectable, InjectionToken, inject } from '@angular/core';
import type { CreateTypes, GlobalOptions, Options } from 'canvas-confetti';
import { BROWSER_WINDOW } from './browser-window';
import { EffectsSettingsService } from './effects-settings.service';

/** `confetti.create` from canvas-confetti. */
export type ConfettiCreate = (canvas: HTMLCanvasElement, options: GlobalOptions) => CreateTypes;

/**
 * Loads canvas-confetti in its own lazy chunk, only when a game is won, so it
 * stays out of the initial bundle. Specs provide a fake.
 */
export const CONFETTI_LOADER = new InjectionToken<() => Promise<ConfettiCreate>>('CONFETTI_LOADER', {
  providedIn: 'root',
  factory: () => () => import('canvas-confetti').then((m) => m.default.create),
});

/** `big` for the winner(s), `light` for everyone else watching. */
export type BurstSize = 'big' | 'light';

/** Tabletop brand + player colours (tokens.css), used if the live tokens can't be read. */
const FALLBACK_COLORS = ['#C8371F', '#EDB43E', '#2E6A4E', '#3B5C8C', '#8A4A6B', '#1F6F78'];
const COLOR_TOKENS = ['--red', '--mus', '--green', '--p4', '--p5', '--p6'];

/**
 * The win confetti: a real burst on our own canvas.
 *
 * - `useWorker: false`: by default canvas-confetti draws in a Web Worker made
 *   from a blob: URL, which our CSP (`worker-src 'self'`) blocks. Drawing on
 *   the main thread needs no CSP change.
 * - Reduced motion (system setting, or Effects not on Full): nothing is loaded or drawn (and the library is told to
 *   skip it too, in case the setting changes later).
 * - The returned stop() cancels pending bursts and clears the canvas; call it
 *   when the screen goes away.
 */
@Injectable({ providedIn: 'root' })
export class ConfettiService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly load = inject(CONFETTI_LOADER);
  private readonly effects = inject(EffectsSettingsService);

  /** Whether the player asked for less motion. */
  reducedMotion(): boolean {
    try {
      return this.browser.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  }

  /** Whether a burst would be drawn: Effects on Full and the system allows motion. */
  canBurst(): boolean {
    return this.effects.motion() && !this.reducedMotion();
  }

  /** Fires a burst on `canvas`; returns stop(). Never throws. Nothing unless {@link canBurst}. */
  celebrate(canvas: HTMLCanvasElement, size: BurstSize): () => void {
    if (!this.canBurst()) return () => undefined;
    let stopped = false;
    let fire: CreateTypes | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];

    this.load()
      .then((create) => {
        if (stopped) return;
        fire = create(canvas, { useWorker: false, resize: true, disableForReducedMotion: true });
        const colors = this.colors();
        for (const { at, options } of size === 'big' ? BIG : LIGHT) {
          timers.push(setTimeout(() => void fire?.({ ...options, colors, disableForReducedMotion: true }), at));
        }
      })
      .catch(() => undefined); // chunk failed to load (offline): no confetti, no error

    return () => {
      if (stopped) return;
      stopped = true;
      timers.forEach(clearTimeout);
      try {
        fire?.reset();
      } catch {
        /* ignore */
      }
    };
  }

  /** The palette from the live tokens (follows the theme), else the light-theme values. */
  private colors(): string[] {
    try {
      const style = this.browser.getComputedStyle(this.browser.document.documentElement);
      const live = COLOR_TOKENS.map((t) => style.getPropertyValue(t).trim()).filter((c) => /^#[0-9a-f]{3,6}$/i.test(c));
      return live.length === COLOR_TOKENS.length ? live : FALLBACK_COLORS;
    } catch {
      return FALLBACK_COLORS;
    }
  }
}

interface Shot {
  at: number;
  options: Options;
}

/** Two side cannons, a pop from the middle, then a smaller second volley: about two seconds. */
const BIG: Shot[] = [
  { at: 0, options: { particleCount: 70, angle: 60, spread: 60, startVelocity: 55, origin: { x: 0, y: 0.75 } } },
  { at: 0, options: { particleCount: 70, angle: 120, spread: 60, startVelocity: 55, origin: { x: 1, y: 0.75 } } },
  { at: 250, options: { particleCount: 90, spread: 100, startVelocity: 35, origin: { x: 0.5, y: 0.35 } } },
  { at: 700, options: { particleCount: 40, angle: 60, spread: 55, startVelocity: 45, origin: { x: 0, y: 0.8 } } },
  { at: 700, options: { particleCount: 40, angle: 120, spread: 55, startVelocity: 45, origin: { x: 1, y: 0.8 } } },
];

/** One small puff over the winner's name: celebrating someone else. */
const LIGHT: Shot[] = [
  { at: 0, options: { particleCount: 36, spread: 70, startVelocity: 26, scalar: 0.8, ticks: 160, origin: { x: 0.5, y: 0.3 } } },
];
