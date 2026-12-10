/**
 * A stand-in `window` for specs of the phone-feature services (provide it as
 * BROWSER_WINDOW): real EventTargets for window, document and the
 * display-mode media query, a Map-backed localStorage, and only the
 * navigator fields (and speech synthesis) a test asks for.
 */
export interface FakeWindowOptions {
  userAgent?: string;
  maxTouchPoints?: number;
  /** iOS `navigator.standalone`. */
  iosStandalone?: boolean;
  /** `(display-mode: standalone)` matches. */
  displayStandalone?: boolean;
  onLine?: boolean;
  vibrate?: (pattern: number[]) => boolean;
  wakeLock?: { request(type: 'screen'): Promise<unknown> };
  storage?: Record<string, string>;
  /** `(prefers-reduced-motion: reduce)` matches. */
  reducedMotion?: boolean;
  /** Gives the window `speechSynthesis` + `SpeechSynthesisUtterance`, with these voices. */
  speech?: { voices?: Partial<SpeechSynthesisVoice>[] };
}

/** What a fake `speechSynthesis` was asked to do. */
export interface FakeSpeech {
  /** `speak:<text>` and `cancel`, in call order. */
  log: string[];
  /** Every utterance passed to speak(). */
  spoken: SpeechSynthesisUtterance[];
}

export interface FakeWindow {
  win: Window;
  store: Map<string, string>;
  reload: jasmine.Spy;
  /** Sets `document.visibilityState` and fires `visibilitychange`. */
  setVisibility(state: 'visible' | 'hidden'): void;
  /** Sets the display mode and fires the media query's `change`. */
  setDisplayStandalone(standalone: boolean): void;
  /** Sets `navigator.onLine` and fires `online` / `offline`. */
  setOnline(online: boolean): void;
  /** Present when the options asked for `speech`. */
  speech: FakeSpeech | null;
}

export function fakeWindow(options: FakeWindowOptions = {}): FakeWindow {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const doc = new EventTarget() as EventTarget & { visibilityState: string };
  doc.visibilityState = 'visible';
  const displayMode = new EventTarget() as EventTarget & { matches: boolean; media: string };
  displayMode.matches = options.displayStandalone ?? false;
  displayMode.media = '(display-mode: standalone)';
  const store = new Map(Object.entries(options.storage ?? {}));
  const reload = jasmine.createSpy('reload');

  const navigator: Record<string, unknown> = {
    userAgent: options.userAgent ?? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36',
    maxTouchPoints: options.maxTouchPoints ?? 5,
    onLine: options.onLine ?? true,
  };
  if (options.iosStandalone !== undefined) navigator['standalone'] = options.iosStandalone;
  if (options.vibrate) navigator['vibrate'] = options.vibrate;
  if (options.wakeLock) navigator['wakeLock'] = options.wakeLock;

  win['document'] = doc;
  win['navigator'] = navigator;
  win['location'] = { reload };
  win['matchMedia'] = (query: string) =>
    query === displayMode.media
      ? displayMode
      : {
          matches: /prefers-reduced-motion/.test(query) && !!options.reducedMotion,
          media: query,
          addEventListener() {},
          removeEventListener() {},
        };
  win['localStorage'] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
  };

  let speech: FakeSpeech | null = null;
  if (options.speech) {
    const fake: FakeSpeech = { log: [], spoken: [] };
    const voices = options.speech.voices ?? [];
    speech = fake;
    win['speechSynthesis'] = {
      speak: (u: SpeechSynthesisUtterance) => {
        fake.log.push(`speak:${u.text}`);
        fake.spoken.push(u);
      },
      cancel: () => void fake.log.push('cancel'),
      getVoices: () => voices,
    };
    win['SpeechSynthesisUtterance'] = class {
      voice: unknown = null;
      lang = '';
      rate = 1;
      pitch = 1;
      volume = 1;
      constructor(public text: string) {}
    };
  }

  return {
    win: win as unknown as Window,
    speech,
    store,
    reload,
    setVisibility(state) {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    setDisplayStandalone(standalone) {
      displayMode.matches = standalone;
      displayMode.dispatchEvent(new Event('change'));
    },
    setOnline(online) {
      navigator['onLine'] = online;
      win.dispatchEvent(new Event(online ? 'online' : 'offline'));
    },
  };
}

/** Lets pending promise callbacks run. */
export function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}
