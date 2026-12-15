import { Injectable, computed, inject, signal } from '@angular/core';
import { I18nService } from '../i18n/i18n.service';
import { hindiNumber } from '../i18n/hindi-numbers';
import { Lang } from '../i18n/types';
import { BROWSER_WINDOW, readStored, writeStored } from './browser-window';

const VOICE_KEY = 'bingo-party-voice';

/** The window's speech API: both halves, or null where there is none. */
interface Speech {
  synth: SpeechSynthesis;
  Utterance: typeof SpeechSynthesisUtterance;
}

/** The gestures iPhone Safari accepts for starting speech (not touchstart). */
const GESTURES = ['touchend', 'click', 'keydown'] as const;

/**
 * Says each called number aloud ("17") with the browser's own speech
 * synthesis: no library, no network. Off by default: the player turns it on
 * with the room menu's Voice switch, and the choice is remembered in
 * localStorage, separate from the sound effects. Where the browser has no
 * `speechSynthesis`, `supported` is false and the toggle is hidden.
 *
 * - Every call cancels whatever is still being said, so speech never falls
 *   behind a burst of auto-calls.
 * - iPhone Safari only speaks after speech was started inside a user
 *   gesture, so the first tap anywhere speaks a silent utterance. This is
 *   armed even while Voice is off, so turning it on mid-game still works.
 * - Prefers an English voice at a natural rate.
 * - In Hindi it speaks the number as Hindi words ("सत्रह") with a `hi-IN`
 *   voice. A device with no Hindi voice keeps speaking English digits, and
 *   `hindiMissing` lets the room menu say so once.
 */
@Injectable({ providedIn: 'root' })
export class VoiceService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly speech: Speech | null = speechOf(this.browser);
  private readonly i18n = inject(I18nService);

  /** Whether this browser can speak at all. */
  readonly supported = this.speech !== null;

  private readonly _enabled = signal(readStored(this.browser, VOICE_KEY) === '1');
  /** The player's choice (off until they turn it on). */
  readonly enabled = this._enabled.asReadonly();

  private readonly voices: Partial<Record<Lang, SpeechSynthesisVoice>> = {};
  private readonly hindiVoices = signal(0);
  /** Hindi is on but this device has no Hindi voice: calls are spoken in English. */
  readonly hindiMissing = computed(() => this.supported && this.i18n.lang() === 'hi' && this.hindiVoices() === 0);

  constructor() {
    if (!this.supported) return;
    this.unlockOnFirstGesture();
    this.countHindiVoices();
    try {
      // Chrome lists its voices late.
      this.speech?.synth.addEventListener?.('voiceschanged', () => this.countHindiVoices());
    } catch {
      /* no event support: the count taken above stands */
    }
  }

  toggle(): void {
    this.setEnabled(!this._enabled());
  }

  setEnabled(on: boolean): void {
    this._enabled.set(on);
    writeStored(this.browser, VOICE_KEY, on ? '1' : '0');
    if (!on) this.stop();
  }

  /** Says a called number, cutting off anything still being said. */
  sayNumber(n: number): void {
    if (!this.speech || !this._enabled()) return;
    try {
      this.speech.synth.cancel();
      const hindi = this.i18n.lang() === 'hi' ? this.pickVoice('hi') : null;
      const voice = hindi ?? this.pickVoice('en');
      const utterance = new this.speech.Utterance(hindi ? hindiNumber(n) : String(n));
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? 'en-US';
      utterance.rate = 1;
      utterance.pitch = 1;
      this.speech.synth.speak(utterance);
    } catch {
      /* speech blocked or broken: never break the game */
    }
  }

  /** Stops speaking now (leaving the room, voice turned off). */
  stop(): void {
    try {
      this.speech?.synth.cancel();
    } catch {
      /* ignore */
    }
  }

  /**
   * A voice for this language: the browser's default one if it speaks it, else
   * a local (offline) one, else any. Voices can load late (Chrome), so a
   * missing voice is looked for again on the next call.
   */
  private pickVoice(lang: Lang): SpeechSynthesisVoice | null {
    const known = this.voices[lang];
    if (known) return known;
    const all = this.speech?.synth.getVoices() ?? [];
    const own = all.filter((v) => (lang === 'hi' ? /^hi([-_]|$)/i : /^en([-_]|$)/i).test(v.lang));
    const home = lang === 'hi' ? /^hi[-_]IN$/i : /^en[-_]US$/i;
    const found =
      own.find((v) => v.default) ?? own.find((v) => v.localService && home.test(v.lang)) ?? own.find((v) => v.localService) ?? own[0];
    if (found) this.voices[lang] = found;
    return found ?? null;
  }

  private countHindiVoices(): void {
    try {
      this.hindiVoices.set((this.speech?.synth.getVoices() ?? []).filter((v) => /^hi([-_]|$)/i.test(v.lang)).length);
    } catch {
      /* speech blocked: no Hindi voice to count */
    }
  }

  /** Speaks one silent utterance inside the first tap/click/key, which unlocks speech on iPhone. */
  private unlockOnFirstGesture(): void {
    const doc = this.browser.document;
    const unlock = () => {
      GESTURES.forEach((e) => doc.removeEventListener(e, unlock, true));
      try {
        const silent = new this.speech!.Utterance(' ');
        silent.volume = 0;
        this.speech!.synth.speak(silent);
      } catch {
        /* speech blocked: calls just stay silent on this phone */
      }
    };
    GESTURES.forEach((e) => doc.addEventListener(e, unlock, { capture: true, passive: true }));
  }
}

/** The page's speech synthesizer and utterance class, or null where either is missing. */
function speechOf(win: Window): Speech | null {
  try {
    const synth = win.speechSynthesis;
    const Utterance = (win as Window & { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
      .SpeechSynthesisUtterance;
    return synth && typeof Utterance === 'function' ? { synth, Utterance } : null;
  } catch {
    return null;
  }
}
