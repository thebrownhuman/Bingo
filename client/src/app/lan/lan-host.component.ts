import { ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { scanFor } from '../components/qr-scanner/open-qr-scanner';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GUEST_NAME_MAX, guestNameError, guestNameHint, tidyGuestName } from '../core/guest-name';
import { I18nService } from '../i18n/i18n.service';
import { LangSwitchComponent } from '../i18n/lang-switch.component';
import { TPipe, TrPipe } from '../i18n/t.pipe';
import { copyText, ShareNavigator } from '../core/invite';
import { WakeLockService } from '../core/wake-lock.service';
import { OFFLINE_STORAGE } from '../offline/local-game.transport';
import { loadOfflinePlayer, saveOfflineName } from '../offline/offline-store';
import { AppDialog } from '../ui/app-dialog.service';
import { FieldComponent, FieldInputDirective } from '../ui/field.component';
import { IconComponent } from '../ui/icon.component';
import { ToastService } from '../ui/toast.service';
import { LanHostTransport, LanPeer, MAX_LAN_PHONES } from './lan-host.transport';
import { hasWebRtc, LinkStatus } from './lan-link';
import { allowCamera, LAN_PAGE_STYLES, LINK_STATUS_TEXT, pairingProblem, scanRequest } from './lan-pairing';
import { LanQr, lanQr } from './lan-qr';

/**
 * `/offline/host`: this phone hosts a game for friends on the same Wi-Fi or
 * hotspot, with no internet. It opens the room, then pairs each friend's
 * phone by trading two codes: the friend scans this phone's code, this phone
 * scans the friend's reply (or both are pasted). Dropped phones are paired
 * again the same way and get their seats back.
 */
@Component({
  selector: 'app-lan-host',
  imports: [TPipe, TrPipe, LangSwitchComponent, FormsModule, FieldComponent, FieldInputDirective, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [LAN_PAGE_STYLES],
  template: `
    <header class="topbar">
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'lan.backOffline' | t" (click)="back()">
        <svg icon="back" />
      </button>
      <span class="spacer"></span>
      <app-lang-switch />
    </header>
    <main class="main lan js-lan-host">
      @if (!webRtc) {
        <p class="notice notice--error" role="alert"><svg icon="alert" /><span>{{ 'lan.noRtc' | t }}</span></p>
      }

      @if (!transport.lan.active()) {
        <section class="card" aria-labelledby="lan-host-h">
          <h1 class="card__title" id="lan-host-h">{{ 'off.host' | t }}</h1>
          <ol class="steps">
            <li><div><b>{{ 'lan.h1' | t }}</b><p>{{ 'lan.h1p' | t }}</p></div></li>
            <li><div><b>{{ 'lan.h2' | t }}</b><p>{{ 'lan.h2pre' | t }} <b>{{ 'off.join' | t }}</b>{{ 'lan.h2post' | t }}</p></div></li>
            <li><div><b>{{ 'lan.h3' | t }}</b><p>{{ 'lan.h3p' | t }}</p></div></li>
          </ol>
        </section>
        <form class="card" [attr.aria-label]="'lan.openRoom' | t" (ngSubmit)="open()" novalidate>
          <app-field [label]="'gj.name' | t" [hint]="hint()" [error]="nameError()">
            <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                   spellcheck="false" [attr.maxlength]="maxLength" class="js-lan-name" />
          </app-field>
          @if (botsGame()) {
            <p class="sm muted">{{ 'lan.endsBots' | t }}</p>
          }
          <button type="submit" class="btn btn--primary btn--block js-lan-open" [disabled]="!webRtc"><svg icon="devices" />{{ 'lan.openRoom' | t }}</button>
        </form>
      } @else {
        @let s = transport.state()!;
        <section class="card" aria-labelledby="lan-room-h">
          <div class="lan__head">
            <h1 class="card__title" id="lan-room-h">{{ 'gj.room' | t }} {{ s.roomCode }}</h1>
            <span class="lan__tag js-lan-count">{{ 'lan.count' | t: { n: s.players.length, max: s.maxPlayers } }}</span>
          </div>
          <ul class="lan__players js-lan-players" [attr.aria-label]="'tv.playersLabel' | t">
            @for (p of s.players; track p.userId) {
              <li [class.is-gone]="!p.connected || p.quit">{{ p.displayName }}</li>
            }
          </ul>
          @if (transport.lan.problem(); as problem) {
            <p class="notice notice--error js-lan-problem" role="alert"><svg icon="wifi-off" /><span>{{ problem | tr }}</span></p>
          }
          <button type="button" class="btn btn--primary btn--block js-lan-go" (click)="goToRoom(s.roomCode)">
            <svg icon="arrow" />{{ (s.status === 'setup' ? 'lan.goRoom' : 'lan.backGame') | t }}
          </button>
        </section>

        @for (peer of pairing(); track peer.id) {
          <section class="card js-lan-slot" [attr.data-slot]="peer.id">
            <div class="lan__head">
              <strong>{{ 'lan.newPhone' | t }}</strong>
              <span class="lan__tag js-lan-slot-status" role="status"
                    [class.lan__tag--ok]="peer.link.status() === 'open'"
                    [class.lan__tag--bad]="peer.link.status() === 'failed' || peer.link.status() === 'lost'">{{ statusText(peer.link.status()) | tr }}</span>
            </div>
            @if (peer.link.status() === 'waiting') {
              <ol class="sm">
                <li>{{ 'lan.slot1pre' | t }} <b>{{ 'off.join' | t }}</b> {{ 'lan.slot1post' | t }}</li>
                <li>{{ 'lan.slot2' | t }}</li>
              </ol>
              @if (qrs()[peer.id]; as q) {
                <div class="lan__qr"><svg [attr.viewBox]="q.viewBox" role="img" [attr.aria-label]="'lan.yourQr' | t" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg></div>
              }
              <button type="button" class="btn btn--primary btn--block js-lan-scan-reply" (click)="scanReply(peer)"><svg icon="qr" />{{ 'lan.scanReply' | t }}</button>
              <details>
                <summary class="sm">{{ 'lan.pasteSummary' | t }}</summary>
                <div class="stack">
                  <textarea readonly class="js-lan-offer-code" [attr.aria-label]="'lan.yourCode' | t">{{ peer.offerCode() }}</textarea>
                  <button type="button" class="btn btn--sm" (click)="copy(peer.offerCode())"><svg icon="copy" />{{ 'lan.copyCode' | t }}</button>
                  <textarea class="js-lan-paste-reply" [attr.aria-label]="'lan.pasteReply' | t" [attr.placeholder]="'lan.pasteReply' | t"
                            (input)="replyDrafts[peer.id] = $any($event.target).value"></textarea>
                  <button type="button" class="btn btn--sm js-lan-connect" (click)="connect(peer, replyDrafts[peer.id] ?? '')">{{ 'lan.connect' | t }}</button>
                </div>
              </details>
            } @else if (peer.link.status() === 'connecting' || peer.link.status() === 'open') {
              <p class="sm muted">{{ 'lan.connecting' | t }}</p>
            }
            @if (slotErrors()[peer.id] ?? peer.link.error(); as e) {
              <p class="lan__err sm js-lan-slot-error" role="alert">{{ e | tr }}</p>
            }
            <button type="button" class="btn btn--sm btn--ghost" (click)="cancel(peer)">
              {{ (peer.link.status() === 'failed' || peer.link.status() === 'lost' ? 'lan.remove' : 'common.cancel') | t }}
            </button>
          </section>
        }

        <button type="button" class="btn btn--block js-lan-add" [disabled]="busy() || full()" (click)="addPhone()">
          <svg icon="plus" />{{ (s.players.length > 1 ? 'lan.addAnother' : 'lan.addPhone') | t }}
        </button>
        @if (camera() === 'unknown') {
          <p class="sm muted">{{ 'lan.cameraAsk' | t }}</p>
        } @else if (camera() === 'denied') {
          <p class="sm muted js-lan-no-camera">{{ 'lan.noCamera' | t }}</p>
        }
        @if (error(); as e) { <p class="lan__err sm js-lan-error" role="alert">{{ e | tr }}</p> }

        <section class="card card--flat sm">
          <strong>{{ 'lan.whilePlay' | t }}</strong>
          <p class="muted">{{ 'lan.whilePlayHelp' | t }}</p>
        </section>
      }
    </main>
  `,
})
export class LanHostComponent implements OnDestroy {
  readonly transport = inject(LanHostTransport);
  private readonly store = inject(OFFLINE_STORAGE);
  private readonly router = inject(Router);
  private readonly win = inject(BROWSER_WINDOW);
  private readonly doc = inject(DOCUMENT);
  private readonly dialogs = inject(AppDialog);
  private readonly toasts = inject(ToastService);
  private readonly wakeLock = inject(WakeLockService);

  private readonly i18n = inject(I18nService);
  readonly hint = computed(() => guestNameHint(this.i18n.lang()));
  readonly maxLength = GUEST_NAME_MAX;
  readonly webRtc = hasWebRtc(this.win);
  name = loadOfflinePlayer(this.store).name ?? '';
  readonly nameError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly camera = signal<'unknown' | 'granted' | 'denied'>('unknown');
  readonly qrs = signal<Record<number, LanQr>>({});
  readonly slotErrors = signal<Record<number, string | null>>({});
  protected replyDrafts: Record<number, string | undefined> = {};

  /** Phones still pairing (seated ones show in the player list). */
  readonly pairing = computed(() => this.transport.peers().filter((p) => p.seat() === null));
  readonly full = computed(() => this.transport.peers().length >= MAX_LAN_PHONES);
  /** A bots game is open here: opening a room ends it. */
  readonly botsGame = computed(() => {
    const s = this.transport.state();
    return !!s && s.status !== 'finished' && !this.transport.lan.active();
  });

  constructor() {
    // Warm the lazy chunks now, while the page may still be online (the service worker caches them anyway).
    void import('qrcode-generator').catch(() => undefined);
    void import('../components/qr-scanner/qr-scanner-dialog.component').catch(() => undefined);
  }

  ngOnDestroy(): void {
    // The game room holds the screen on during a game; pairing has no game yet.
    if (this.transport.state()?.status !== 'in_progress') this.wakeLock.hold(false);
  }

  statusText(status: LinkStatus): string {
    return LINK_STATUS_TEXT[status];
  }

  back(): void {
    void this.router.navigate(['/offline']);
  }

  open(): void {
    const name = tidyGuestName(this.name);
    const problem = guestNameError(name, this.i18n.lang());
    this.nameError.set(problem);
    if (problem) return;
    saveOfflineName(this.store, name);
    const ack = this.transport.newLanGame(name);
    if (!ack.ok) {
      this.error.set(ack.error ?? "Couldn't open the room.");
      return;
    }
    this.wakeLock.hold(true);
  }

  goToRoom(code: string): void {
    void this.router.navigate(['/offline/room', code]);
  }

  async addPhone(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.wakeLock.hold(true);
    try {
      // Before the first code: with the camera allowed, Chrome puts this phone's real Wi-Fi address in it.
      if (this.camera() === 'unknown') this.camera.set((await allowCamera(this.win.navigator)) ? 'granted' : 'denied');
      const peer = await this.transport.addPhone();
      const code = peer.offerCode();
      if (code) {
        const q = await lanQr(code);
        this.qrs.update((m) => ({ ...m, [peer.id]: q }));
      }
    } catch (err) {
      this.error.set(pairingProblem(err));
    } finally {
      this.busy.set(false);
    }
  }

  async scanReply(peer: LanPeer): Promise<void> {
    const outcome = await scanFor(this.dialogs, scanRequest('answer', this.i18n.lang()));
    if (typeof outcome === 'object') await this.connect(peer, outcome.scanned);
    else if (outcome === 'unavailable') this.setSlotError(peer, "Couldn't open the scanner. Pair by copy and paste below.");
  }

  async connect(peer: LanPeer, code: string): Promise<void> {
    this.setSlotError(peer, null);
    if (!code.trim()) return this.setSlotError(peer, 'Paste their reply code first.');
    try {
      await this.transport.acceptReply(peer, code.trim());
    } catch (err) {
      this.setSlotError(peer, pairingProblem(err));
    }
  }

  cancel(peer: LanPeer): void {
    this.transport.cancelPhone(peer);
  }

  async copy(text: string | null): Promise<void> {
    if (!text) return;
    const ok = await copyText(text, this.win.navigator as ShareNavigator, this.doc);
    if (ok) this.toasts.success(this.i18n.t('lan.copied'));
    else this.toasts.warn(this.i18n.t('lan.copyFail'));
  }

  private setSlotError(peer: LanPeer, message: string | null): void {
    this.slotErrors.update((m) => ({ ...m, [peer.id]: message }));
  }
}
