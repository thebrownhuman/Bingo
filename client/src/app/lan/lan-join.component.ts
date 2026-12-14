import { ChangeDetectionStrategy, Component, DOCUMENT, effect, inject, OnDestroy, signal, untracked } from '@angular/core';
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
import { JOIN_URL, LanGuestTransport } from './lan-guest.transport';
import { hasWebRtc } from './lan-link';
import { LAN_PAGE_STYLES, LINK_STATUS_TEXT, pairingProblem, scanRequest } from './lan-pairing';
import { LanQr, lanQr } from './lan-qr';

/**
 * `/offline/join`: this phone joins a friend's phone on the same Wi-Fi or
 * hotspot. It scans (or pastes) the host's code, shows a reply code for the
 * host to scan, and goes to the room once the host's phone seats it. The
 * same steps take a dropped phone back to its seat.
 */
@Component({
  selector: 'app-lan-join',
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
    <main class="main lan js-lan-join">
      @if (!webRtc) {
        <p class="notice notice--error" role="alert"><svg icon="alert" /><span>This browser can't connect phones directly. Try an up-to-date Chrome or Safari.</span></p>
      }
      @if (transport.farewell(); as bye) {
        <p class="notice notice--error js-lan-farewell" role="alert"><svg icon="info" /><span>{{ bye.message }}</span></p>
      }
      @if (transport.joined(); as code) {
        <section class="card js-lan-seated">
          <strong>You're in room {{ code }}</strong>
          <button type="button" class="btn btn--primary btn--block js-lan-back-to-room" (click)="goToRoom(code)"><svg icon="arrow" />Back to the room</button>
        </section>
      }

      @if (!reply()) {
        <section class="card" aria-labelledby="lan-join-h">
          <h1 class="card__title" id="lan-join-h">Join a phone</h1>
          <ol class="steps">
            <li><div><b>Join the host's Wi-Fi</b><p>Connect to the hotspot (or Wi-Fi) the host's phone is on. No internet needed.</p></div></li>
            <li><div><b>Scan the host's code</b><p>On the host's phone, they tap <b>Add a phone</b> and a QR code appears.</p></div></li>
            <li><div><b>Show your reply</b><p>A code appears here for the host to scan. Then you're in.</p></div></li>
          </ol>
        </section>
        <section class="card">
          <app-field label="Your name" [hint]="hint" [error]="nameError()">
            <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                   spellcheck="false" [attr.maxlength]="maxLength" class="js-lan-name" />
          </app-field>
          <button type="button" class="btn btn--primary btn--block js-lan-scan-offer" [disabled]="busy() || !webRtc" (click)="scanOffer()"><svg icon="qr" />Scan the host's code</button>
          <details>
            <summary class="sm">Paste a code instead</summary>
            <div class="stack">
              <textarea class="js-lan-paste-offer" aria-label="Paste the host's code" placeholder="Paste the host's code"
                        (input)="offerDraft = $any($event.target).value"></textarea>
              <button type="button" class="btn btn--sm js-lan-use-code" [disabled]="busy() || !webRtc" (click)="useOffer(offerDraft)">Use this code</button>
            </div>
          </details>
          @if (error(); as e) { <p class="lan__err sm js-lan-error" role="alert">{{ e }}</p> }
        </section>
      } @else {
        <section class="card js-lan-reply">
          <div class="lan__head">
            <strong>Show this to the host</strong>
            <span class="lan__tag js-lan-status" role="status"
                  [class.lan__tag--ok]="transport.linkStatus() === 'open'"
                  [class.lan__tag--bad]="failed()">{{ statusText() }}</span>
          </div>
          @if (!failed()) {
            <p class="sm muted">The host taps <b>Scan the reply</b> and points their camera here. Keep this screen on.</p>
            @if (replyQr(); as q) {
              <div class="lan__qr"><svg [attr.viewBox]="q.viewBox" role="img" aria-label="Your reply as a QR code" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg></div>
            }
            <details>
              <summary class="sm">Pair by copy and paste</summary>
              <div class="stack">
                <textarea readonly class="js-lan-reply-code" aria-label="Your reply code">{{ reply() }}</textarea>
                <button type="button" class="btn btn--sm" (click)="copy(reply())"><svg icon="copy" />Copy your reply</button>
              </div>
            </details>
          } @else {
            <p class="lan__err sm js-lan-error" role="alert">{{ linkError() }}</p>
          }
          <button type="button" class="btn btn--sm btn--ghost js-lan-start-over" (click)="startOver()"><svg icon="refresh" />Start over</button>
        </section>
      }
    </main>
  `,
})
export class LanJoinComponent implements OnDestroy {
  readonly transport = inject(LanGuestTransport);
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
  readonly reply = signal<string | null>(null);
  readonly replyQr = signal<LanQr | null>(null);
  protected offerDraft = '';

  constructor() {
    void import('qrcode-generator').catch(() => undefined);
    void import('../components/qr-scanner/qr-scanner-dialog.component').catch(() => undefined);
    // Seated by the host after this page's pairing: off to the room.
    effect(() => {
      const code = this.transport.joined();
      if (code && this.reply()) untracked(() => this.goToRoom(code));
    });
  }

  ngOnDestroy(): void {
    if (this.transport.state()?.status !== 'in_progress') this.wakeLock.hold(false);
  }

  failed(): boolean {
    const s = this.transport.linkStatus();
    return s === 'failed' || s === 'lost';
  }

  statusText(): string {
    const s = this.transport.linkStatus();
    return s === 'waiting' ? 'Waiting for the host' : s === 'open' ? 'Joining…' : LINK_STATUS_TEXT[s];
  }

  linkError(): string {
    return "Couldn't reach the host's phone. Check you're both on the same Wi-Fi or hotspot, then start over and scan a new code.";
  }

  back(): void {
    void this.router.navigate(['/offline']);
  }

  goToRoom(code: string): void {
    void this.router.navigate([JOIN_URL, 'room', code]);
  }

  async scanOffer(): Promise<void> {
    if (!this.checkName()) return;
    const outcome = await scanFor(this.dialogs, scanRequest('offer'));
    if (typeof outcome === 'object') await this.useOffer(outcome.scanned);
    else if (outcome === 'unavailable') this.error.set("Couldn't open the scanner. Paste the code instead.");
  }

  async useOffer(code: string): Promise<void> {
    if (this.busy() || !this.checkName()) return;
    this.error.set(null);
    if (!code.trim()) return this.error.set("Paste the host's code first.");
    this.busy.set(true);
    this.wakeLock.hold(true);
    try {
      const reply = await this.transport.pair(code.trim(), tidyGuestName(this.name));
      this.replyQr.set(await lanQr(reply));
      this.reply.set(reply);
    } catch (err) {
      this.error.set(pairingProblem(err));
    } finally {
      this.busy.set(false);
    }
  }

  startOver(): void {
    this.reply.set(null);
    this.replyQr.set(null);
    this.error.set(null);
  }

  async copy(text: string | null): Promise<void> {
    if (!text) return;
    const ok = await copyText(text, this.win.navigator as ShareNavigator, this.doc);
    if (ok) this.toasts.success('Code copied');
    else this.toasts.warn("Couldn't copy. Select the code and copy it by hand.");
  }

  private checkName(): boolean {
    const name = tidyGuestName(this.name);
    const problem = guestNameError(name);
    this.nameError.set(problem);
    if (!problem) saveOfflineName(this.store, name);
    return !problem;
  }
}
