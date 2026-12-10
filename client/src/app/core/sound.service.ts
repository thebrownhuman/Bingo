import { Injectable, signal } from '@angular/core';

const MUTE_KEY = 'bingo-party-muted';

/** One synthesized note: frequency (Hz), start offset and duration (seconds). */
interface Note {
  freq: number;
  at: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
}

type AudioContextCtor = new () => AudioContext;

/** Overall level: the notes peak at about 0.25 x this, a modest volume. */
const MASTER_VOLUME = 0.6;

/**
 * Game sound effects synthesized with the Web Audio API (no asset files).
 *
 * - Every public method is safe to call anywhere: if Web Audio is missing,
 *   blocked, or muted it silently does nothing.
 * - Mobile browsers only allow audio after a user gesture, so the context is
 *   created/resumed on the first pointer/key/touch event on the page.
 * - The mute flag is a signal, persisted to localStorage. Sounds are on by
 *   default. Vibration has its own toggle (HapticsService).
 */
@Injectable({ providedIn: 'root' })
export class SoundService {
  private readonly _muted = signal<boolean>(readMuted());
  /** True when sounds are off. */
  readonly muted = this._muted.asReadonly();

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private unavailable = false;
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

  /** Two-note rising chime: it's your turn. */
  yourTurn(): void {
    this.play([
      { freq: 659.25, at: 0, dur: 0.14, type: 'triangle' },
      { freq: 987.77, at: 0.12, dur: 0.22, type: 'triangle' },
    ]);
  }

  /** Soft two-step pop: someone joined the room. */
  playerJoined(): void {
    this.play([
      { freq: 587.33, at: 0, dur: 0.08, type: 'sine', gain: 0.45 },
      { freq: 880, at: 0.07, dur: 0.12, type: 'sine', gain: 0.45 },
    ]);
  }

  /** Soft blip: a number was called. */
  numberCalled(): void {
    this.play([{ freq: 523.25, at: 0, dur: 0.09, type: 'sine', gain: 0.5 }]);
  }

  /** Quick major arpeggio: you completed a line. */
  lineCompleted(): void {
    this.play([
      { freq: 523.25, at: 0, dur: 0.12, type: 'triangle' },
      { freq: 659.25, at: 0.09, dur: 0.12, type: 'triangle' },
      { freq: 783.99, at: 0.18, dur: 0.22, type: 'triangle' },
    ]);
  }

  /** Little fanfare: you won. */
  win(): void {
    this.play([
      { freq: 523.25, at: 0, dur: 0.14, type: 'square', gain: 0.35 },
      { freq: 659.25, at: 0.13, dur: 0.14, type: 'square', gain: 0.35 },
      { freq: 783.99, at: 0.26, dur: 0.14, type: 'square', gain: 0.35 },
      { freq: 1046.5, at: 0.39, dur: 0.5, type: 'triangle' },
      { freq: 783.99, at: 0.39, dur: 0.5, type: 'triangle', gain: 0.5 },
    ]);
  }

  /** Gentle descending tones: someone else won. */
  lose(): void {
    this.play([
      { freq: 392.0, at: 0, dur: 0.2, type: 'sine' },
      { freq: 329.63, at: 0.18, dur: 0.2, type: 'sine' },
      { freq: 261.63, at: 0.36, dur: 0.4, type: 'sine' },
    ]);
  }

  private play(notes: Note[]): void {
    if (this._muted()) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;
    try {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const t0 = ctx.currentTime + 0.01;
      for (const n of notes) {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const peak = 0.25 * (n.gain ?? 1);
        const start = t0 + n.at;
        const end = start + n.dur;
        osc.type = n.type ?? 'sine';
        osc.frequency.setValueAtTime(n.freq, start);
        // Short attack + exponential release avoids clicks.
        env.gain.setValueAtTime(0.0001, start);
        env.gain.exponentialRampToValueAtTime(peak, start + 0.012);
        env.gain.exponentialRampToValueAtTime(0.0001, end);
        osc.connect(env).connect(this.master);
        osc.start(start);
        osc.stop(end + 0.02);
      }
    } catch {
      /* never let a sound effect break the game */
    }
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
