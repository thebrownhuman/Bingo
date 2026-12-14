import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DOCUMENT, OnDestroy, computed, inject, signal } from '@angular/core';
import { BROWSER_WINDOW, readStored, writeStored } from '../../core/browser-window';
import { copyText, ShareNavigator } from '../../core/invite';
import { WakeLockService } from '../../core/wake-lock.service';
import { scanFor } from '../../components/qr-scanner/open-qr-scanner';
import type { ScanRequest } from '../../components/qr-scanner/qr-scanner-dialog.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { GuestSlot, LanGuest, LanHost, LinkStatus, MAX_GUESTS, MAX_NAME, MAX_TEXT } from './lan-session';
import { LanQr, lanQr } from '../../lan/lan-qr';
import { looksLikeSignal, measureSignal, SignalCodeError, SignalKind } from '../../lan/signal-codec';

const NAME_KEY = 'bingo.lab.name';

const STATUS_TEXT: Record<LinkStatus, string> = {
  preparing: 'Making a code…',
  waiting: 'Waiting for the reply',
  connecting: 'Connecting…',
  open: 'Connected',
  lost: 'Disconnected',
  failed: "Couldn't connect",
};

function scanRequest(kind: SignalKind): ScanRequest {
  const offer = kind === 'offer';
  return {
    heading: offer ? "Scan the host's code" : "Scan the player's reply",
    intro: offer ? "Point the camera at the QR code on the host's phone." : "Point the camera at the reply QR code on the player's phone.",
    prompt: offer ? "Point your camera at the QR code on the host's screen." : "Point your camera at the reply on the player's screen.",
    accept: (v) => looksLikeSignal(v, kind),
    rejected: offer ? "That's not a host code. Scan the code on the host's phone." : "That's not a reply code. Scan the reply on the player's phone.",
    insteadLabel: 'Paste the code instead',
    instead: 'paste the code instead',
  };
}

function problem(err: unknown): string {
  if (err instanceof SignalCodeError) return err.message;
  const name = (err as { name?: string })?.name;
  if (name === 'OperationError' || name === 'InvalidAccessError' || name === 'InvalidStateError') {
    return "This phone couldn't use that code. Make a new code and try again.";
  }
  return `Something went wrong: ${(err as Error)?.message ?? String(err)}`;
}

/**
 * Hidden lab page (`/lab/lan`, linked from nowhere): proves phones with no
 * internet can play together over one Wi-Fi or hotspot. The host pairs up to
 * three guests by trading QR codes (no server), then everyone shares a
 * counter and a chat over WebRTC data channels, with live round-trip times.
 */
@Component({
  selector: 'app-lan-lab',
  imports: [IconComponent, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .lab{max-width:560px;width:100%;margin:0 auto}
    .lab ol{margin:0;padding-left:1.3em;display:grid;gap:6px}
    .lab textarea{width:100%;min-height:76px;border-radius:12px;border:2px solid var(--ink-2);background:var(--inset);color:var(--ink);padding:10px;font:500 13px/1.3 ui-monospace,monospace;word-break:break-all;resize:vertical}
    .lab__qr{display:grid;place-items:center;padding:10px;background:#fff;border-radius:16px;border:2px solid var(--edge);justify-self:center}
    .lab__qr svg{display:block;width:min(300px,78vw);height:min(300px,78vw)}
    .lab__head{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .lab__tag{font-weight:800;font-size:14px;padding:4px 10px;border-radius:99px;background:var(--inset)}
    .lab__tag--ok{background:var(--green,#1d7a3a);color:#fff}
    .lab__tag--bad{background:var(--red);color:var(--on-red)}
    .lab__err{color:var(--red-text);font-weight:700;margin:0}
    .lab__count{font:800 64px/1 var(--font-display);text-align:center;margin:0}
    .lab__chat{list-style:none;margin:0;padding:0;display:grid;gap:4px;max-height:220px;overflow:auto}
    .lab__row{display:flex;gap:8px}
    .lab__row input{flex:1;min-width:0}
    .lab__two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  `],
  template: `
    <header class="topbar"><div class="brand"><svg icon="devices" />LAN play lab</div></header>
    <main class="main lab js-lan-lab">
      <p class="muted">Test page. Play with no internet: every phone on the same Wi-Fi or on one phone's hotspot. One phone hosts; up to {{ maxGuests }} join.</p>

      @switch (role()) {
        @case ('choose') {
          <section class="card">
            <label class="field">
              <span class="field__label">Your name</span>
              <input class="field__input js-name" [value]="name()" [maxLength]="maxName" autocomplete="nickname"
                     (input)="setName($any($event.target).value)" />
            </label>
            <button type="button" class="btn btn--primary btn--block js-host" [disabled]="!name().trim()" (click)="startHost()">Host a game</button>
            <button type="button" class="btn btn--block js-join" [disabled]="!name().trim()" (click)="startGuest()">Join a game</button>
          </section>
          <section class="card card--flat sm">
            <strong>Before you start</strong>
            <ol>
              <li>Open this page on every phone once while online (or install the app), so it works offline later.</li>
              <li>Put every phone on the same Wi-Fi, or turn on a hotspot on one phone and join it from the others. Mobile data can be off.</li>
              <li>Keep every screen on while you play. A locked phone drops out.</li>
            </ol>
          </section>
        }

        @case ('host') {
          @if (camera() !== 'granted') {
            <section class="card js-camera-step">
              <strong>Step 1: allow the camera</strong>
              <p class="sm muted">You'll scan each player's reply. Allowing it now also lets this phone share its real Wi-Fi address, which helps players connect.</p>
              <button type="button" class="btn btn--block js-allow-camera" (click)="allowCamera()"><svg icon="qr" />Allow the camera</button>
              @if (camera() === 'denied') {
                <p class="lab__err sm" role="alert">No camera. You can still pair by pasting codes.</p>
              }
            </section>
          }

          @for (slot of host()!.slots(); track slot.id) {
            <section class="card js-slot" [attr.data-slot]="slot.id">
              <div class="lab__head">
                <strong>{{ slot.name() ?? 'Player ' + slot.id }}</strong>
                <span class="lab__tag js-slot-status" [class.lab__tag--ok]="slot.link.status() === 'open'"
                      [class.lab__tag--bad]="slot.link.status() === 'failed' || slot.link.status() === 'lost'"
                      role="status">{{ statusText(slot.link.status()) }}@if (slot.link.status() === 'open' && slot.link.rtt() !== null) { · {{ slot.link.rtt() }} ms}@if (slot.link.status() === 'open' && slot.link.stale()) { · not responding}</span>
              </div>

              @if (slot.link.status() === 'waiting') {
                <ol class="sm">
                  <li>On the player's phone: open this page, tap <b>Join a game</b>, and scan this code.</li>
                  <li>Then scan the reply code the player's phone shows.</li>
                </ol>
                @if (qrs()[slot.id]; as q) {
                  <div class="lab__qr"><svg [attr.viewBox]="q.viewBox" role="img" aria-label="Host code QR" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg></div>
                }
                <button type="button" class="btn btn--primary btn--block js-scan-reply" (click)="scanReply(slot)"><svg icon="qr" />Scan the reply</button>
                <details>
                  <summary class="sm">Pair by copy and paste</summary>
                  <div class="stack">
                    <textarea readonly class="js-offer-code" aria-label="Host code">{{ slot.offerCode() }}</textarea>
                    <button type="button" class="btn btn--sm" (click)="copy(slot.offerCode())"><svg icon="copy" />Copy host code</button>
                    <textarea class="js-paste-reply" aria-label="Paste the reply code" placeholder="Paste the reply code"
                              (input)="replyDrafts[slot.id] = $any($event.target).value"></textarea>
                    <button type="button" class="btn btn--sm js-connect" (click)="connect(slot, replyDrafts[slot.id] ?? '')">Connect</button>
                  </div>
                </details>
              } @else if (slot.link.status() === 'preparing') {
                <p class="sm muted">Making a code…</p>
              } @else if (slot.link.status() === 'connecting') {
                <p class="sm muted">Connecting over Wi-Fi…</p>
              }
              @if (slotErrors()[slot.id] ?? slot.link.error(); as e) {
                <p class="lab__err sm js-slot-error" role="alert">{{ e }}</p>
              }
              @if (slot.link.status() === 'failed' || slot.link.status() === 'lost') {
                <button type="button" class="btn btn--sm js-remove" (click)="host()!.remove(slot)">Remove</button>
              }
            </section>
          }

          <button type="button" class="btn btn--block js-add-player" [disabled]="busy() || host()!.activeGuests() >= maxGuests" (click)="addPlayer()">
            <svg icon="plus" />{{ host()!.slots().length ? 'Add another player' : 'Add a player' }}
          </button>
          @if (hostError(); as e) { <p class="lab__err sm" role="alert">{{ e }}</p> }

          @if (host()!.players().length > 1) {
            <ng-container *ngTemplateOutlet="demo" />
          }
          @if (details(); as d) {
            <details class="sm muted js-details">
              <summary>Technical details</summary>
              Host code {{ d.codeChars }} characters (QR version {{ d.version }}). Whole SDP: {{ d.sdpChars }} characters, {{ d.fullCodeChars }} as a code.
            </details>
          }
        }

        @case ('guest') {
          @let g = guest()!;
          @if (!reply()) {
            <section class="card">
              <strong>Step 1: scan the host's code</strong>
              <p class="sm muted">On the host's phone, tap <b>Add a player</b>. A QR code appears.</p>
              <button type="button" class="btn btn--primary btn--block js-scan-offer" [disabled]="busy()" (click)="scanOffer()"><svg icon="qr" />Scan the host's code</button>
              <details>
                <summary class="sm">Paste a code instead</summary>
                <div class="stack">
                  <textarea class="js-paste-offer" aria-label="Paste the host code" placeholder="Paste the host code"
                            (input)="offerDraft = $any($event.target).value"></textarea>
                  <button type="button" class="btn btn--sm js-use-code" [disabled]="busy()" (click)="useOffer(offerDraft)">Use this code</button>
                </div>
              </details>
              @if (guestError(); as e) { <p class="lab__err sm js-guest-error" role="alert">{{ e }}</p> }
            </section>
          } @else if (g.link.status() === 'waiting' || g.link.status() === 'connecting') {
            <section class="card">
              <strong>Step 2: show this reply to the host</strong>
              <p class="sm muted">The host taps <b>Scan the reply</b> and points their camera here. Keep this screen on.</p>
              @if (replyQr(); as q) {
                <div class="lab__qr"><svg [attr.viewBox]="q.viewBox" role="img" aria-label="Reply code QR" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg></div>
              }
              <details>
                <summary class="sm">Pair by copy and paste</summary>
                <div class="stack">
                  <textarea readonly class="js-reply-code" aria-label="Reply code">{{ reply() }}</textarea>
                  <button type="button" class="btn btn--sm" (click)="copy(reply())"><svg icon="copy" />Copy reply code</button>
                </div>
              </details>
              <p class="sm muted" role="status">Waiting for the host…</p>
            </section>
          } @else {
            <section class="card">
              <div class="lab__head">
                <strong>Host</strong>
                <span class="lab__tag js-guest-status" [class.lab__tag--ok]="g.link.status() === 'open'"
                      [class.lab__tag--bad]="g.link.status() !== 'open'" role="status">{{ statusText(g.link.status()) }}@if (g.link.status() === 'open' && g.link.rtt() !== null) { · {{ g.link.rtt() }} ms}@if (g.link.status() === 'open' && g.link.stale()) { · not responding}</span>
              </div>
              @if (g.link.error(); as e) {
                <p class="lab__err sm js-guest-error" role="alert">{{ e }}</p>
                <button type="button" class="btn btn--sm js-restart" (click)="restartGuest()"><svg icon="refresh" />Start over</button>
              }
            </section>
            @if (g.link.status() === 'open') {
              <ng-container *ngTemplateOutlet="demo" />
            }
          }
        }
      }

      <ng-template #demo>
        <section class="card js-demo">
          <div class="lab__head"><strong>Shared counter</strong><span class="sm muted js-players">{{ players().join(', ') }}</span></div>
          <p class="lab__count js-counter" aria-live="polite">{{ counter() }}</p>
          <button type="button" class="btn btn--primary btn--block js-inc" (click)="increment()"><svg icon="plus" />Add one</button>
          <strong>Chat</strong>
          <ul class="lab__chat js-chat" aria-live="polite">
            @for (line of chat(); track $index) { <li><b>{{ line.from }}:</b> {{ line.text }}</li> }
          </ul>
          <form class="lab__row" (submit)="send($event, msg)">
            <input #msg class="field__input js-chat-input" aria-label="Message" [maxLength]="maxText" autocomplete="off" />
            <button type="submit" class="btn btn--sm js-send">Send</button>
          </form>
        </section>
      </ng-template>
    </main>
  `,
})
export class LanLabComponent implements OnDestroy {
  private readonly win = inject(BROWSER_WINDOW);
  private readonly doc = inject(DOCUMENT);
  private readonly dialogs = inject(AppDialog);
  private readonly toasts = inject(ToastService);
  private readonly wakeLock = inject(WakeLockService);

  protected readonly maxGuests = MAX_GUESTS;
  protected readonly maxName = MAX_NAME;
  protected readonly maxText = MAX_TEXT;

  readonly role = signal<'choose' | 'host' | 'guest'>('choose');
  readonly name = signal(readStored(this.win, NAME_KEY) ?? '');
  readonly host = signal<LanHost | null>(null);
  readonly guest = signal<LanGuest | null>(null);
  readonly camera = signal<'unknown' | 'granted' | 'denied'>('unknown');
  readonly busy = signal(false);
  readonly hostError = signal<string | null>(null);
  readonly guestError = signal<string | null>(null);
  readonly slotErrors = signal<Record<number, string | null>>({});
  readonly qrs = signal<Record<number, LanQr>>({});
  readonly reply = signal<string | null>(null);
  readonly replyQr = signal<LanQr | null>(null);
  readonly details = signal<{ sdpChars: number; fullCodeChars: number; codeChars: number; version: number } | null>(null);

  protected replyDrafts: Record<number, string | undefined> = {};
  protected offerDraft = '';

  protected readonly counter = computed(() => this.host()?.counter() ?? this.guest()?.state().counter ?? 0);
  protected readonly chat = computed(() => this.host()?.chat() ?? this.guest()?.state().chat ?? []);
  protected readonly players = computed(() => this.host()?.players() ?? this.guest()?.state().players ?? []);

  constructor() {
    // Warm the lazy chunks now, while the page may still be online (the service worker caches them anyway).
    void import('qrcode-generator').catch(() => undefined);
    void import('../../components/qr-scanner/qr-scanner-dialog.component').catch(() => undefined);
  }

  ngOnDestroy(): void {
    this.host()?.close();
    this.guest()?.close();
    this.wakeLock.hold(false);
  }

  protected statusText(s: LinkStatus): string {
    return STATUS_TEXT[s];
  }

  setName(value: string): void {
    this.name.set(value.slice(0, MAX_NAME));
    writeStored(this.win, NAME_KEY, this.name().trim());
  }

  startHost(): void {
    if (!this.hasWebRtc()) {
      this.toasts.warn("This browser can't make direct connections (WebRTC).");
      return;
    }
    this.host.set(new LanHost(this.name().trim()));
    this.role.set('host');
    this.wakeLock.hold(true);
  }

  startGuest(): void {
    if (!this.hasWebRtc()) {
      this.toasts.warn("This browser can't make direct connections (WebRTC).");
      return;
    }
    this.guest.set(new LanGuest(this.name().trim()));
    this.role.set('guest');
    this.wakeLock.hold(true);
  }

  /** Camera permission: needed to scan replies, and makes Chrome share real IPs instead of mDNS names. */
  async allowCamera(): Promise<void> {
    try {
      const stream = await this.win.navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      for (const t of stream.getTracks()) t.stop();
      this.camera.set('granted');
    } catch {
      this.camera.set('denied');
    }
  }

  async addPlayer(): Promise<void> {
    const host = this.host();
    if (!host || this.busy()) return;
    this.busy.set(true);
    this.hostError.set(null);
    try {
      const slot = await host.addGuest();
      const code = slot?.offerCode();
      if (slot && code) {
        const q = await lanQr(code);
        this.qrs.update((m) => ({ ...m, [slot.id]: q }));
        const sdp = slot.link.localSdp();
        if (sdp) this.details.set({ ...(await measureSignal(sdp, 'offer')), version: q.version });
      }
    } catch (err) {
      this.hostError.set(problem(err));
    } finally {
      this.busy.set(false);
    }
  }

  async scanReply(slot: GuestSlot): Promise<void> {
    const outcome = await scanFor(this.dialogs, scanRequest('answer'));
    if (typeof outcome === 'object') await this.connect(slot, outcome.scanned);
    else if (outcome === 'unavailable') this.setSlotError(slot, "Couldn't open the scanner. Pair by copy and paste below.");
  }

  async connect(slot: GuestSlot, code: string): Promise<void> {
    this.setSlotError(slot, null);
    if (!code.trim()) return this.setSlotError(slot, 'Paste the reply code first.');
    try {
      await slot.link.accept(code);
    } catch (err) {
      this.setSlotError(slot, problem(err));
    }
  }

  async scanOffer(): Promise<void> {
    const outcome = await scanFor(this.dialogs, scanRequest('offer'));
    if (typeof outcome === 'object') await this.useOffer(outcome.scanned);
    else if (outcome === 'unavailable') this.guestError.set("Couldn't open the scanner. Paste the code instead.");
  }

  async useOffer(code: string): Promise<void> {
    const guest = this.guest();
    if (!guest || this.busy()) return;
    this.guestError.set(null);
    if (!code.trim()) return this.guestError.set('Paste the host code first.');
    this.busy.set(true);
    try {
      const reply = await guest.answer(code);
      this.replyQr.set(await lanQr(reply));
      this.reply.set(reply);
    } catch (err) {
      this.guestError.set(problem(err));
      // A peer connection that took a remote offer can't take another: start a fresh one.
      this.restartGuest(false);
    } finally {
      this.busy.set(false);
    }
  }

  restartGuest(clearError = true): void {
    this.guest()?.close();
    this.guest.set(new LanGuest(this.name().trim()));
    this.reply.set(null);
    this.replyQr.set(null);
    if (clearError) this.guestError.set(null);
  }

  increment(): void {
    this.host()?.increment();
    this.guest()?.increment();
  }

  send(event: Event, input: HTMLInputElement): void {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    this.host()?.say(text);
    this.guest()?.say(text);
    input.value = '';
  }

  async copy(text: string | null): Promise<void> {
    if (!text) return;
    const ok = await copyText(text, this.win.navigator as ShareNavigator, this.doc);
    if (ok) this.toasts.success('Code copied');
    else this.toasts.warn("Couldn't copy. Select the code and copy it by hand.");
  }

  private hasWebRtc(): boolean {
    return typeof (this.win as Window & { RTCPeerConnection?: unknown }).RTCPeerConnection === 'function';
  }

  private setSlotError(slot: GuestSlot, message: string | null): void {
    this.slotErrors.update((m) => ({ ...m, [slot.id]: message }));
  }
}
