import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { BROWSER_WINDOW } from './browser-window';
import { SocketService } from './socket.service';
import { I18nService } from '../i18n/i18n.service';
import { ToastService } from '../ui/toast.service';

/** How often, at most, coming back to the app looks for a new version. */
export const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Tells the player when a new version of the app has been downloaded by the
 * service worker: a "New version" toast with a Reload button. It never
 * reloads by itself, and while a game is in progress or its results are on
 * screen the toast waits, so it never covers the board or the results.
 *
 * A home-screen app can stay open for days, so it also looks for a new
 * version whenever the app comes back to the front (at most every 15 minutes).
 */
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly updates = inject(SwUpdate);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);
  private readonly socket = inject(SocketService);
  private readonly browser = inject(BROWSER_WINDOW);

  private readonly ready = signal(false);
  /** True once a new version is waiting for a reload. */
  readonly updateReady = this.ready.asReadonly();
  /** A game is running, or its results are up: the toast (it stays until used) waits. */
  private readonly inGame = computed(() => {
    const status = this.socket.state()?.status;
    return status === 'in_progress' || status === 'finished';
  });
  private toastId: number | null = null;
  private lastCheck = Date.now();

  constructor() {
    if (!this.updates.isEnabled) return;
    const destroyRef = inject(DestroyRef);

    const versions = this.updates.versionUpdates.subscribe((event) => {
      if (event.type === 'VERSION_READY') this.ready.set(true);
    });
    // The cached app is broken (files gone from the server): a reload fixes it too.
    const broken = this.updates.unrecoverable.subscribe(() => this.ready.set(true));

    effect(() => {
      const show = this.ready() && !this.inGame();
      untracked(() => (show ? this.showToast() : this.hideToast()));
    });

    const doc = this.browser.document;
    const onVisibility = () => {
      if (doc.visibilityState !== 'visible' || this.ready()) return;
      if (Date.now() - this.lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
      this.lastCheck = Date.now();
      this.updates.checkForUpdate().catch(() => undefined);
    };
    doc.addEventListener('visibilitychange', onVisibility);

    destroyRef.onDestroy(() => {
      versions.unsubscribe();
      broken.unsubscribe();
      doc.removeEventListener('visibilitychange', onVisibility);
    });
  }

  /** Loads the new version (the service worker serves it on reload). */
  reload(): void {
    this.browser.location.reload();
  }

  private showToast(): void {
    if (this.toastId !== null) return;
    this.toastId = this.toasts.info(this.i18n.t('upd.title'), {
      icon: 'refresh',
      detail: this.i18n.t('upd.detail'),
      action: { label: this.i18n.t('upd.reload'), run: () => this.reload() },
    });
  }

  private hideToast(): void {
    if (this.toastId === null) return;
    this.toasts.dismiss(this.toastId);
    this.toastId = null;
  }
}
