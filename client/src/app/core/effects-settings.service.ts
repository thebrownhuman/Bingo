import { Injectable, computed, inject, signal } from '@angular/core';
import { BROWSER_WINDOW, readStored, writeStored } from './browser-window';

/**
 * - `full`: every effect, with motion (heartbeat, sparkle, shake, confetti).
 * - `reduced`: the same cues without motion: still glows, toasts, sounds and haptics.
 * - `off`: none of the tension effects (the Sounds and Vibration switches still
 *   cover the game's own sounds and buzzes).
 */
export type EffectsLevel = 'full' | 'reduced' | 'off';
export const EFFECTS_LEVELS: readonly EffectsLevel[] = ['full', 'reduced', 'off'];
export const EFFECTS_KEY = 'bingo-party-effects';

/**
 * The player's "Effects" choice, kept in localStorage. With nothing stored it
 * follows the system: `prefers-reduced-motion` starts at Reduced, else Full.
 * Sound on/off is the existing Sounds switch (SoundService), not this.
 */
@Injectable({ providedIn: 'root' })
export class EffectsSettingsService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly _level = signal<EffectsLevel>(this.initial());
  readonly level = this._level.asReadonly();
  /** Any tension effect at all. */
  readonly on = computed(() => this._level() !== 'off');
  /** Effects may move (pulse, sparkle, shake, confetti). */
  readonly motion = computed(() => this._level() === 'full');

  setLevel(level: EffectsLevel): void {
    this._level.set(level);
    writeStored(this.browser, EFFECTS_KEY, level);
  }

  private initial(): EffectsLevel {
    const stored = readStored(this.browser, EFFECTS_KEY);
    if (stored && (EFFECTS_LEVELS as readonly string[]).includes(stored)) return stored as EffectsLevel;
    try {
      return this.browser.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full';
    } catch {
      return 'full';
    }
  }
}
