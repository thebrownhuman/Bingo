import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { BROWSER_WINDOW, readStored, writeStored } from './browser-window';

/** Chrome's install event (not in the TypeScript DOM lib). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const IOS_HINT_KEY = 'bingo-party-ios-install-hint';

/**
 * "Put Bingo Party on your home screen":
 *
 * - Android / desktop Chrome fire `beforeinstallprompt` once the app is
 *   installable; it is kept, and `install()` shows the browser's own dialog.
 * - iPhone and iPad have no such event in any browser: `showIosHint` shows
 *   the Add to Home Screen steps for the browser in use (`iosBrowser`), once,
 *   until dismissed.
 * - Both stay hidden when the app already runs from the home screen.
 *
 * Created at app start (see app.config) so the early install event is not missed.
 */
@Injectable({ providedIn: 'root' })
export class InstallPromptService {
  private readonly browser = inject(BROWSER_WINDOW);
  private deferred: BeforeInstallPromptEvent | null = null;
  private readonly ios = isIos(this.browser.navigator);
  /** Which iOS browser this is, for the hint's wording (meaningless off iOS). */
  readonly iosBrowser: IosBrowser = iosBrowser(this.browser.navigator.userAgent ?? '');

  private readonly _standalone = signal(isStandalone(this.browser));
  private readonly offered = signal(false);
  private readonly iosHintDismissed = signal(readStored(this.browser, IOS_HINT_KEY) === 'dismissed');

  /** Running as an installed app (home screen), not in a browser tab. */
  readonly standalone = this._standalone.asReadonly();
  /** The browser offered to install: show an "Install app" button. */
  readonly canInstall = computed(() => this.offered() && !this._standalone());
  /** iPhone/iPad in the browser, hint not dismissed yet. */
  readonly showIosHint = computed(() => this.ios && !this._standalone() && !this.iosHintDismissed());

  constructor() {
    const win = this.browser;
    const onPrompt = (event: Event) => {
      // Skip Chrome's own mini-infobar: the lobby shows our button instead.
      event.preventDefault();
      this.deferred = event as BeforeInstallPromptEvent;
      this.offered.set(true);
    };
    const onInstalled = () => {
      this.deferred = null;
      this.offered.set(false);
    };
    const displayMode = win.matchMedia?.('(display-mode: standalone)');
    const onDisplayMode = () => this._standalone.set(isStandalone(win));

    win.addEventListener('beforeinstallprompt', onPrompt);
    win.addEventListener('appinstalled', onInstalled);
    displayMode?.addEventListener?.('change', onDisplayMode);
    inject(DestroyRef).onDestroy(() => {
      win.removeEventListener('beforeinstallprompt', onPrompt);
      win.removeEventListener('appinstalled', onInstalled);
      displayMode?.removeEventListener?.('change', onDisplayMode);
    });
  }

  /** Shows the browser's install dialog. Resolves true if the player accepted. */
  async install(): Promise<boolean> {
    const event = this.deferred;
    if (!event) return false;
    // A prompt event works once; the browser fires a new one if it can offer again.
    this.deferred = null;
    this.offered.set(false);
    try {
      await event.prompt();
      return (await event.userChoice).outcome === 'accepted';
    } catch {
      return false;
    }
  }

  dismissIosHint(): void {
    this.iosHintDismissed.set(true);
    writeStored(this.browser, IOS_HINT_KEY, 'dismissed');
  }
}

/** Launched from the home screen (Android/desktop display mode, or iOS `navigator.standalone`). */
export function isStandalone(win: Window): boolean {
  return (
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone, iPod or iPad (iPadOS asks for the desktop site, so it reads as a Mac with a touch screen). */
export function isIos(nav: Navigator): boolean {
  const ua = nav.userAgent ?? '';
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}

/** The iOS browsers whose Add to Home Screen steps the hint knows. `other` is an in-app browser or anything unknown. */
export type IosBrowser = 'safari' | 'chrome' | 'firefox' | 'edge' | 'other';

/**
 * Tells iOS browsers apart by their user agent. Every iOS browser runs on WebKit and
 * says "Safari", so the app's own token decides: CriOS (Chrome), FxiOS (Firefox),
 * EdgiOS (Edge). Safari itself has "Version/… Safari/…"; in-app browsers (Facebook,
 * Instagram, the Google app, …) leave one of those out or add their own token.
 */
export function iosBrowser(ua: string): IosBrowser {
  if (/CriOS\//.test(ua)) return 'chrome';
  if (/FxiOS\//.test(ua)) return 'firefox';
  if (/EdgiOS\//.test(ua)) return 'edge';
  const inApp = /FBAN|FBAV|FB_IAB|Instagram|GSA\/|Line\/|Twitter|Snapchat|LinkedInApp|MicroMessenger|OPiOS|YaBrowser|DuckDuckGo|Ddg\//.test(ua);
  if (!inApp && /Version\/[\d.]+.*Safari\//.test(ua)) return 'safari';
  return 'other';
}
