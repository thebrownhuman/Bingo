import { Injectable, signal } from '@angular/core';
import { ZZFX_SAMPLE_RATE, ZzfxParams, zzfxSamples } from './zzfx';

const MUTE_KEY = 'bingo-party-muted';

/** One ZzFX sound in a preset, started `at` seconds after the first. */
interface Layer {
  at: number;
  zzfx: ZzfxParams;
}

export type SoundName = 'call' | 'yourTurn' | 'line' | 'win' | 'lose' | 'join' | 'tick';

/*
 * The game's sounds as ZzFX presets (see zzfx.ts). Parameter order:
 * [volume, randomness, frequency, attack, sustain, release, shape, shapeCurve,
 *  slide, deltaSlide, pitchJump, pitchJumpTime, repeatTime, noise, modulation,
 *  bitCrush, delay, sustainVolume, decay, tremolo, filter].
 * Shapes: 0 sine, 1 triangle, 5 pulse (shapeCurve = 2 x duty). A negative
 * filter is a low-pass at that many Hz. Randomness is 0 so each sound is the
 * same every time (and can be built once). Notes: C5 523.25, E5 659.25,
 * G5 783.99, B5 987.77, C6 1046.5.
 */
export const SOUND_PRESETS: Record<SoundName, readonly Layer[]> = {
  /** A soft rising "bwip", like a ball popping out of the cage: a number was called. */
  call: [{ at: 0, zzfx: [0.55, 0, 523.25, 0.004, 0.02, 0.075, 0, 1, 4] }],
  /** Two struck bell notes (E5, B5) with a faint overtone: it's your turn. */
  yourTurn: [
    { at: 0, zzfx: [0.85, 0, 659.25, 0.004, 0.04, 0.12, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.6, 0.03] },
    { at: 0.12, zzfx: [0.85, 0, 987.77, 0.004, 0.08, 0.24, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.6, 0.03] },
    { at: 0.12, zzfx: [0.18, 0, 1975.53, 0.002, 0.01, 0.16] },
  ],
  /** Plucked C-E-G arpeggio with a little sparkle on top: you completed a line. */
  line: [
    { at: 0, zzfx: [0.8, 0, 523.25, 0.004, 0.03, 0.1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.02] },
    { at: 0.08, zzfx: [0.8, 0, 659.25, 0.004, 0.03, 0.1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.02] },
    { at: 0.16, zzfx: [0.85, 0, 783.99, 0.004, 0.08, 0.26, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.02] },
    { at: 0.16, zzfx: [0.15, 0, 1567.98, 0.002, 0.02, 0.2] },
  ],
  /**
   * Fanfare: three soft-edged pulse notes, then a C major chord that
   * shimmers (tremolo) under a little glitter trill: you won.
   */
  win: [
    { at: 0, zzfx: [0.32, 0, 523.25, 0.006, 0.08, 0.06, 5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -2600] },
    { at: 0.13, zzfx: [0.32, 0, 659.25, 0.006, 0.08, 0.06, 5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -2600] },
    { at: 0.26, zzfx: [0.32, 0, 783.99, 0.006, 0.08, 0.06, 5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -2600] },
    { at: 0.39, zzfx: [0.9, 0, 1046.5, 0.008, 0.3, 0.4, 1, 1, 0, 0, 0, 0, 0.09, 0, 0, 0, 0, 0.8, 0.04, 0.25] },
    { at: 0.39, zzfx: [0.45, 0, 783.99, 0.008, 0.3, 0.4, 1, 1, 0, 0, 0, 0, 0.09, 0, 0, 0, 0, 0.8, 0.04, 0.25] },
    { at: 0.42, zzfx: [0.12, 0, 2093, 0, 0.25, 0.2, 0, 1, 0, 0, 523.25, 0.03, 0.06] },
  ],
  /** Gentle falling G-E-C, the last note drooping a little: someone else won. */
  lose: [
    { at: 0, zzfx: [0.8, 0, 392, 0.01, 0.08, 0.14, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, 0.02] },
    { at: 0.18, zzfx: [0.8, 0, 329.63, 0.01, 0.08, 0.14, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, 0.02] },
    { at: 0.36, zzfx: [0.8, 0, 261.63, 0.01, 0.16, 0.3, 0, 1, -0.06, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, 0.02] },
  ],
  /** Two quick rising bubbles (D5, A5): someone joined the room. */
  join: [
    { at: 0, zzfx: [0.45, 0, 587.33, 0.003, 0.02, 0.06, 0, 1, 2] },
    { at: 0.07, zzfx: [0.45, 0, 880, 0.003, 0.03, 0.1, 0, 1, 2] },
  ],
  /** A soft, short wooden tick: the last seconds of your turn. */
  tick: [{ at: 0, zzfx: [0.4, 0, 1318.5, 0.001, 0.004, 0.035, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -3000] }],
};

type AudioContextCtor = new () => AudioContext;

/** Overall level: the presets peak at about 0.15-0.3 x this, a modest volume. */
const MASTER_VOLUME = 0.6;

/**
 * Game sound effects synthesized with ZzFX (no asset files).
 *
 * - Every public method is safe to call anywhere: if Web Audio is missing,
 *   blocked, or muted it silently does nothing.
 * - This service owns the one AudioContext: made on first use, resumed on the
 *   first pointer/key/touch event (mobile browsers need a gesture). ZzFX only
 *   renders samples; each preset is rendered once into AudioBuffers.
 * - The mute flag is a signal, persisted to localStorage. Sounds are on by
 *   default. Vibration (HapticsService) and the spoken calls (VoiceService)
 *   have their own toggles.
 */
@Injectable({ providedIn: 'root' })
export class SoundService {
  private readonly _muted = signal<boolean>(readMuted());
  /** True when sounds are off. */
  readonly muted = this._muted.asReadonly();

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private unavailable = false;
  private readonly buffers = new Map<SoundName, AudioBuffer[]>();
  /** Re-attaches the gesture unlock listeners (set up by listenForFirstGesture). */
  private rearmUnlock: (() => void) | null = null;

  constructor() {
    this.listenForFirstGesture();
  }

  toggleMute(): void {
    this.setMuted(!this._muted());
  }

  setMuted(muted: boolean): void {
    this._muted.set(muted);
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      /* storage disabled (private mode) — keep the in-memory value */
    }
  }

  /** Two bell notes: it's your turn. */
  yourTurn(): void {
    this.play('yourTurn');
  }

  /** Two rising bubbles: someone joined the room. */
  playerJoined(): void {
    this.play('join');
  }

  /** Soft pop: a number was called. */
  numberCalled(): void {
    this.play('call');
  }

  /** Plucked arpeggio: you completed a line. */
  lineCompleted(): void {
    this.play('line');
  }

  /** Little fanfare: you won. */
  win(): void {
    this.play('win');
  }

  /** A soft tick: the last seconds of your turn. */
  tick(): void {
    this.play('tick');
  }

  /** Gentle descending tones: someone else won. */
  lose(): void {
    this.play('lose');
  }

  private play(name: SoundName): void {
    if (this._muted()) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;
    try {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const t0 = ctx.currentTime + 0.01;
      const layers = SOUND_PRESETS[name];
      const buffers = this.buffersFor(ctx, name);
      layers.forEach((layer, i) => {
        const source = ctx.createBufferSource();
        source.buffer = buffers[i];
        source.connect(this.master!);
        source.start(t0 + layer.at);
      });
    } catch {
      /* never let a sound effect break the game */
    }
  }

  /** The preset's layers rendered once, then reused (an AudioBuffer can be played many times). */
  private buffersFor(ctx: AudioContext, name: SoundName): AudioBuffer[] {
    let buffers = this.buffers.get(name);
    if (!buffers) {
      buffers = SOUND_PRESETS[name].map((layer) => {
        const samples = zzfxSamples(layer.zzfx);
        const buffer = ctx.createBuffer(1, samples.length, ZZFX_SAMPLE_RATE);
        buffer.getChannelData(0).set(samples);
        return buffer;
      });
      this.buffers.set(name, buffers);
    }
    return buffers;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx || this.unavailable) return this.ctx;
    try {
      const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
      const Ctor = (w?.['AudioContext'] ?? w?.['webkitAudioContext']) as AudioContextCtor | undefined;
      if (!Ctor) {
        this.unavailable = true;
        return null;
      }
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = MASTER_VOLUME;
      this.master.connect(this.ctx.destination);
      // iOS suspends/interrupts the context when the app is backgrounded or a
      // call comes in; the next tap has to resume it again.
      const ctx = this.ctx;
      ctx.addEventListener?.('statechange', () => {
        if (ctx.state !== 'running') this.rearmUnlock?.();
      });
    } catch {
      this.unavailable = true;
      this.ctx = null;
      this.master = null;
    }
    return this.ctx;
  }

  /**
   * Mobile browsers keep a new AudioContext suspended until it is resumed
   * inside a user gesture. iOS Safari only counts `touchend`/`click`/`keydown`
   * (not `touchstart` or a touch `pointerdown`) as such a gesture, and also
   * wants a sound actually started in it, so the unlock plays one silent
   * sample. Listeners stay armed until the context really is running, and
   * re-arm whenever iOS suspends/interrupts it again (backgrounding, calls).
   */
  private listenForFirstGesture(): void {
    if (typeof document === 'undefined') return;
    const events = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const;
    let armed = false;
    const disarm = () => {
      armed = false;
      events.forEach((e) => document.removeEventListener(e, unlock, true));
    };
    const arm = () => {
      if (armed) return;
      armed = true;
      events.forEach((e) => document.addEventListener(e, unlock, { capture: true, passive: true }));
    };
    const unlock = () => {
      const ctx = this.ensureContext();
      if (!ctx) return disarm();
      if (ctx.state === 'running') return disarm();
      try {
        // A one-sample silent buffer started inside the gesture: required by iOS.
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
      } catch {
        /* ignore — resume() below is the main thing */
      }
      ctx.resume().then(
        () => {
          if (ctx.state === 'running') disarm();
        },
        () => undefined,
      );
    };
    this.rearmUnlock = arm;
    arm();
  }
}

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}
