import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { SwPush } from '@angular/service-worker';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { BROWSER_WINDOW } from './browser-window';
import { isIos, isStandalone } from './install-prompt.service';
import { serverUrl } from './server.config';

/**
 * Where this device stands with push alerts:
 *  - `loading`      still asking the server and the service worker.
 *  - `unavailable`  the server has no push keys (or this is a guest): no switch at all.
 *  - `unsupported`  this browser can't do Web Push (or the service worker is off).
 *  - `ios-install`  iPhone/iPad in Safari: alerts need the app on the home screen (iOS 16.4+).
 *  - `blocked`      notifications are blocked in the browser's settings.
 *  - `off` / `on`   the switch.
 *  - `busy`         turning on or off.
 */
export type PushAlertsState = 'loading' | 'unavailable' | 'unsupported' | 'ios-install' | 'blocked' | 'off' | 'on' | 'busy';

interface KeyReply {
  enabled: boolean;
  publicKey?: string;
}

/**
 * Opt-in push alerts ("your turn", "game started", guest joined) through
 * Angular's service worker (SwPush): it shows the server's alerts and opens
 * the room when one is tapped. Off by default; the browser's permission
 * prompt appears only when the player turns the switch on. The device's
 * subscription is the source of truth: if one exists the switch is on, and
 * it is sent to the server again each time this loads, so the server never
 * forgets a device that is still subscribed.
 *
 * Only the room menu uses this, so it loads with the room page, not the
 * app's first bundle.
 */
@Injectable({ providedIn: 'root' })
export class PushAlertsService {
  private readonly http = inject(HttpClient);
  /** Missing where the service worker isn't provided (dev server, specs): alerts are then unsupported. */
  private readonly swPush = inject(SwPush, { optional: true });
  private readonly auth = inject(AuthService);
  private readonly browser = inject(BROWSER_WINDOW);

  private readonly _state = signal<PushAlertsState>('loading');
  readonly state = this._state.asReadonly();
  /** Show the menu item at all: not for guests, nor while the server has push off. */
  readonly visible = computed(() => this._state() !== 'unavailable' && this._state() !== 'loading');
  /** The switch can be flipped (otherwise the item only explains why not). */
  readonly actionable = computed(() => this._state() === 'on' || this._state() === 'off');
  /** Last failure to show next to the switch, if any. */
  readonly error = signal<string | null>(null);

  private publicKey: string | null = null;
  private loaded: Promise<void> | null = null;
  /** Bumped by `reset`, so a load still running for the last account can't set this one's state. */
  private session = 0;

  constructor() {
    // Signed out, or someone else signed in (this service outlives both):
    // work the state out again for whoever is signed in next.
    let account = untracked(() => this.accountKey());
    effect(() => {
      const now = this.accountKey();
      if (now !== account) untracked(() => this.reset());
      account = now;
    });
  }

  private accountKey(): string | null {
    const user = this.auth.current()?.user;
    return user ? `${user.guest === true ? 'guest' : 'account'}:${user.userId}` : null;
  }

  /** Forgets everything worked out so far; the next `load` starts over. */
  reset(): void {
    this.session += 1;
    this.loaded = null;
    this.publicKey = null;
    this.error.set(null);
    this._state.set('loading');
  }

  /** Works out the state once (later calls share the first). */
  load(): Promise<void> {
    return (this.loaded ??= this.refresh());
  }

  async toggle(): Promise<void> {
    const state = this._state();
    if (state === 'on') await this.turnOff();
    else if (state === 'off') await this.turnOn();
  }

  private async refresh(): Promise<void> {
    const session = this.session;
    const current = () => session === this.session;
    const set = (state: PushAlertsState) => {
      if (current()) this._state.set(state);
    };
    if (this.auth.isGuest) {
      set('unavailable');
      return;
    }
    let reply: KeyReply | null = null;
    try {
      reply = await firstValueFrom(this.http.get<KeyReply>(`${serverUrl()}/api/push/key`));
    } catch {
      reply = null;
    }
    if (!reply?.enabled || !reply.publicKey) {
      set('unavailable');
      return;
    }
    if (!current()) return;
    this.publicKey = reply.publicKey;
    if (!this.browserCanPush()) {
      set(isIos(this.browser.navigator) && !isStandalone(this.browser) ? 'ios-install' : 'unsupported');
      return;
    }
    if (this.permission() === 'denied') {
      set('blocked');
      return;
    }
    const existing = await this.currentSubscription();
    if (!current()) return;
    if (existing && this.permission() === 'granted') {
      set('on');
      // Re-send it: the server may have dropped it (signed out everywhere, restore).
      void this.saveOnServer(existing).catch(() => undefined);
    } else {
      set('off');
    }
  }

  private async turnOn(): Promise<void> {
    if (!this.publicKey || !this.swPush) return;
    const swPush = this.swPush;
    this.error.set(null);
    this._state.set('busy');
    let sub: PushSubscription;
    try {
      // Asks for notification permission (only now, on the player's tap).
      sub = await swPush.requestSubscription({ serverPublicKey: this.publicKey });
    } catch {
      if (this.permission() === 'denied') {
        this._state.set('blocked');
      } else {
        this.error.set("Couldn't turn on alerts. Try again.");
        this._state.set('off');
      }
      return;
    }
    try {
      await this.saveOnServer(sub);
      this._state.set('on');
    } catch {
      // The server didn't take it: don't leave a subscription nobody sends to.
      await swPush.unsubscribe().catch(() => undefined);
      this.error.set("Couldn't turn on alerts. Try again.");
      this._state.set('off');
    }
  }

  private async turnOff(): Promise<void> {
    this.error.set(null);
    this._state.set('busy');
    const sub = await this.currentSubscription();
    if (sub) {
      await firstValueFrom(this.http.post(`${serverUrl()}/api/push/unsubscribe`, { endpoint: sub.endpoint })).catch(() => undefined);
    }
    await this.swPush?.unsubscribe().catch(() => undefined);
    this._state.set('off');
  }

  private saveOnServer(sub: PushSubscription): Promise<unknown> {
    return firstValueFrom(this.http.post(`${serverUrl()}/api/push/subscribe`, { subscription: sub.toJSON() }));
  }

  private currentSubscription(): Promise<PushSubscription | null> {
    return this.swPush ? firstValueFrom(this.swPush.subscription).catch(() => null) : Promise.resolve(null);
  }

  private browserCanPush(): boolean {
    const win = this.browser as Window & { Notification?: unknown; PushManager?: unknown };
    return !!this.swPush?.isEnabled && typeof win.Notification === 'function' && typeof win.PushManager === 'function';
  }

  private permission(): NotificationPermission {
    const win = this.browser as Window & { Notification?: { permission?: NotificationPermission } };
    return win.Notification?.permission ?? 'default';
  }
}
