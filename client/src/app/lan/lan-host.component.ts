import { ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { scanFor } from '../components/qr-scanner/open-qr-scanner';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GUEST_NAME_HINT, GUEST_NAME_MAX, guestNameError, tidyGuestName } from '../core/guest-name';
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
  imports: [FormsModule, FieldComponent, FieldInputDirective, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [LAN_PAGE_STYLES],
  template: `
    <header class="topbar">
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Back to offline games" (click)="back()">
        <svg icon="back" />
      </button>
      <span class="spacer"></span>
    </header>
    <main class="main lan js-lan-host">
      @if (!webRtc) {
        <p class="notice notice--error" role="alert"><svg icon="alert" /><span>This browser can't connect phones directly. Try an up-to-date Chrome or Safari.</span></p>
      }

      @if (!transport.lan.active()) {
        <section class="card" aria-labelledby="lan-host-h">
          <h1 class="card__title" id="lan-host-h">Host on this phone</h1>
          <ol class="steps">
            <li><div><b>Turn on your hotspot</b><p>Or use a Wi-Fi everyone is already on. No internet needed: mobile data can be off.</p></div></li>
            <li><div><b>Friends join your Wi-Fi</b><p>Then each friend opens Bingo and taps <b>Join a phone</b>.</p></div></li>
            <li><div><b>Pair each phone</b><p>They scan your code, then you scan the reply on their screen.</p></div></li>
          </ol>
        </section>
        <form class="card" aria-label="Open a room" (ngSubmit)="open()" novalidate>
          <app-field label="Your name" [hint]="hint" [error]="nameError()">
            <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                   spellcheck="false" [attr.maxlength]="maxLength" class="js-lan-name" />
          </app-field>
          @if (botsGame()) {
            <p class="sm muted">This ends your game with bots.</p>
          }
          <button type="submit" class="btn btn--primary btn--block js-lan-open" [disabled]="!webRtc"><svg icon="devices" />Open a room</button>
        </form>
      } @else {
        @let s = transport.state()!;
        <section class="card" aria-labelledby="lan-room-h">
          <div class="lan__head">
            <h1 class="card__title" id="lan-room-h">Room {{ s.roomCode }}</h1>
            <span class="lan__tag js-lan-count">{{ s.players.length }} of {{ s.maxPlayers }}</span>
          </div>
          <ul class="lan__players js-lan-players" aria-label="Players">
            @for (p of s.players; track p.userId) {
              <li [class.is-gone]="!p.connected || p.quit">{{ p.displayName }}</li>
            }
          </ul>
          @if (transport.lan.problem(); as problem) {
            <p class="notice notice--error js-lan-problem" role="alert"><svg icon="wifi-off" /><span>{{ problem }}</span></p>
          }
          <button type="button" class="btn btn--primary btn--block js-lan-go" (click)="goToRoom(s.roomCode)">
            <svg icon="arrow" />{{ s.status === 'setup' ? 'Go to the room' : 'Back to the game' }}
          </button>
        </section>

        @for (peer of pairing(); track peer.id) {
          <section class="card js-lan-slot" [attr.data-slot]="peer.id">
            <div class="lan__head">
              <strong>New phone</strong>
              <span class="lan__tag js-lan-slot-status" role="status"
                    [class.lan__tag--ok]="peer.link.status() === 'open'"
                    [class.lan__tag--bad]="peer.link.status() === 'failed' || peer.link.status() === 'lost'">{{ statusText(peer.link.status()) }}</span>
            </div>
            @if (peer.link.status() === 'waiting') {
              <ol class="sm">
                <li>On your friend's phone: tap <b>Join a phone</b> and scan this code.</li>
                <li>Then scan the reply their phone shows.</li>
              </ol>
              @if (qrs()[peer.id]; as q) {
                <div class="lan__qr"><svg [attr.viewBox]="q.viewBox" role="img" aria-label="Your code as a QR code" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg></div>
              }
              <button type="button" class="btn btn--primary btn--block js-lan-scan-reply" (click)="scanReply(peer)"><svg icon="qr" />Scan the reply</button>
              <details>
                <summary class="sm">Pair by copy and paste</summary>
                <div class="stack">
                  <textarea readonly class="js-lan-offer-code" aria-label="Your code">{{ peer.offerCode() }}</textarea>
                  <button type="button" class="btn btn--sm" (click)="copy(peer.offerCode())"><svg icon="copy" />Copy your code</button>
                  <textarea class="js-lan-paste-reply" aria-label="Paste their reply code" placeholder="Paste their reply code"
                            (input)="replyDrafts[peer.id] = $any($event.target).value"></textarea>
                  <button type="button" class="btn btn--sm js-lan-connect" (click)="connect(peer, replyDrafts[peer.id] ?? '')">Connect</button>
                </div>
              </details>
            } @else if (peer.link.status() === 'connecting' || peer.link.status() === 'open') {
              <p class="sm muted">Connecting over Wi-Fi…</p>
            }
            @if (slotErrors()[peer.id] ?? peer.link.error(); as e) {
              <p class="lan__err sm js-lan-slot-error" role="alert">{{ e }}</p>
            }
            <button type="button" class="btn btn--sm btn--ghost" (click)="cancel(peer)">
              {{ peer.link.status() === 'failed' || peer.link.status() === 'lost' ? 'Remove' : 'Cancel' }}
            </button>
          </section>
        }

        <button type="button" class="btn btn--block js-lan-add" [disabled]="busy() || full()" (click)="addPhone()">
          <svg icon="plus" />{{ s.players.length > 1 ? 'Add another phone' : 'Add a phone' }}
        </button>
        @if (camera() === 'unknown') {
          <p class="sm muted">Your phone asks for the camera, to scan each reply.</p>
        } @else if (camera() === 'denied') {
          <p class="sm muted js-lan-no-camera">No camera: pair by copy and paste instead.</p>
        }
        @if (error(); as e) { <p class="lan__err sm js-lan-error" role="alert">{{ e }}</p> }

        <section class="card card--flat sm">
          <strong>While you play</strong>
          <p class="muted">Keep every screen on and every phone on this Wi-Fi. A phone that drops out keeps its seat: add it again here and it picks up where it left off.</p>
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

  readonly hint = GUEST_NAME_HINT;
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
    const problem = guestNameError(name);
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
    const outcome = await scanFor(this.dialogs, scanRequest('answer'));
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
    if (ok) this.toasts.success('Code copied');
    else this.toasts.warn("Couldn't copy. Select the code and copy it by hand.");
  }

  private setSlotError(peer: LanPeer, message: string | null): void {
    this.slotErrors.update((m) => ({ ...m, [peer.id]: message }));
  }
}
