import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import {
  ChangeDetectionStrategy, Component, DOCUMENT, ElementRef, OnDestroy, afterNextRender, computed, inject, signal, viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { joinPath } from '../../core/invite';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { FRAME_DECODER_LOADER, FrameDecoder } from './qr-decoder';
import { parseScannedCode } from './scanned-code';

export type ScanState =
  | 'starting' | 'scanning' | 'denied' | 'no-camera' | 'busy' | 'insecure' | 'unsupported' | 'decoder' | 'failed';

/** What the dialog closes with when the person picks "Type the code instead". */
export const SCAN_TYPE_INSTEAD = 'type';

/** Gap between decode attempts: quick enough to feel instant, light on phone batteries. */
export const SCAN_INTERVAL_MS = 150;

/** The "not a Bingo room code" hint goes once no QR has been read for this long. */
export const NOT_OURS_CLEAR_MS = 2000;

/** The status lines, with the way out ("type the room code instead") filled in. */
export function scanMessages(instead: string, lang: Lang = 'en'): Record<ScanState, string> {
  const Instead = instead.charAt(0).toUpperCase() + instead.slice(1);
  const p = { instead, Instead };
  return {
    starting: translate(lang, 'qr.starting'),
    scanning: translate(lang, 'qr.scanning'),
    denied: translate(lang, 'qr.denied', p),
    'no-camera': translate(lang, 'qr.noCamera', p),
    busy: translate(lang, 'qr.busy', p),
    insecure: translate(lang, 'qr.insecure', p),
    unsupported: translate(lang, 'qr.unsupported', p),
    decoder: translate(lang, 'qr.decoder', p),
    failed: translate(lang, 'qr.failed', p),
  };
}

export const SCAN_MESSAGES: Record<ScanState, string> = scanMessages('type the room code instead');
export const NOT_OURS_MESSAGE = "That's not a Bingo room code. Point at the QR code in the Bingo room.";

/**
 * Scanning for something other than a join link (the LAN lab's pairing
 * codes): the dialog closes with `{ scanned: value }` for the first decoded
 * value `accept` takes, and the wording comes from here.
 */
export interface ScanRequest {
  heading: string;
  intro: string;
  /** Status line while the camera runs. */
  prompt: string;
  accept: (value: string) => boolean;
  /** Shown while a QR that `accept` refused is in view. */
  rejected: string;
  /** Label of the fallback button, e.g. "Paste the code instead". */
  insteadLabel: string;
  /** The fallback inside the error messages, e.g. "paste the code instead". */
  instead: string;
}

export interface ScanResult {
  scanned: string;
}

/** getUserMedia error name → what to tell the person. */
function cameraErrorState(err: unknown): ScanState {
  switch ((err as { name?: string })?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'no-camera';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'busy';
    default:
      return 'failed';
  }
}

/**
 * "Scan to join": back camera preview, a frame to aim with, and a decoder
 * reading frames until it finds one of this app's join links (or a bare room
 * code). Then it stops the camera and goes to `/join/CODE`, where the usual
 * join / guest / sign-in flow takes over. Every camera track is stopped on
 * success, on error, on close and when the dialog is torn down.
 */
@Component({
  selector: 'app-qr-scanner-dialog',
  imports: [TPipe, DialogShellComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .scan{display:grid;justify-items:center;gap:var(--s-3,12px);margin-top:var(--s-4,16px)}
    .scan__view{position:relative;width:min(100%,320px);aspect-ratio:1;border-radius:var(--r-lg,18px);overflow:hidden;background:#000}
    .scan__view[hidden]{display:none}
    .scan__video{display:block;width:100%;height:100%;object-fit:cover}
    .scan__frame{position:absolute;inset:14%;border:3px solid #fff;border-radius:16px;box-shadow:0 0 0 100vmax rgba(0,0,0,.4)}
    .scan__line{position:absolute;left:6%;right:6%;top:50%;height:2px;border-radius:2px;background:#fff;opacity:.8}
    @media (prefers-reduced-motion:no-preference){.scan__line{animation:scan-line 2.4s ease-in-out infinite alternate}}
    @keyframes scan-line{from{top:8%}to{top:92%}}
    .scan__status{margin:0;min-height:3em;text-align:center;font-weight:600}
    .scan__status--err{color:var(--red-text)}
  `],
  template: `
    <app-dialog-shell center closable [heading]="request?.heading ?? ('qr.title' | t)">
      {{ request?.intro ?? ('qr.intro' | t) }}
      <div dialogExtra class="scan">
        <div class="scan__view" [hidden]="!live()">
          <video #video class="scan__video js-scan-video" playsinline muted autoplay [attr.aria-label]="'qr.preview' | t"></video>
          <div class="scan__frame" aria-hidden="true"><span class="scan__line"></span></div>
        </div>
        <p class="scan__status js-scan-status" [class.scan__status--err]="isError()" role="status" aria-live="polite">{{ message() }}</p>
      </div>
      @if (canRetry()) {
        <button dialogAction type="button" class="btn js-scan-retry" (click)="retry()"><svg icon="refresh"></svg>{{ 'qr.tryAgain' | t }}</button>
      }
      <button dialogAction type="button" class="btn js-scan-type" (click)="typeInstead()">{{ request?.insteadLabel ?? ('qr.typeInstead' | t) }}</button>
    </app-dialog-shell>
  `,
})
export class QrScannerDialogComponent implements OnDestroy {
  private readonly win = inject(BROWSER_WINDOW);
  private readonly doc = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly ref = inject(DialogRef, { optional: true });
  private readonly loadDecoder = inject(FRAME_DECODER_LOADER);
  protected readonly request = inject<ScanRequest | null | undefined>(DIALOG_DATA, { optional: true });
  private readonly i18n = inject(I18nService);
  private readonly messages = computed(() => {
    const lang = this.i18n.lang();
    return this.request
      ? { ...scanMessages(this.request.instead, lang), scanning: this.request.prompt }
      : scanMessages(translate(lang, 'qr.insteadRoom'), lang);
  });
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');

  readonly state = signal<ScanState>('starting');
  /** Last decoded QR wasn't ours: say so, keep scanning. Clears after {@link NOT_OURS_CLEAR_MS} with no QR in view. */
  readonly notOurs = signal(false);
  private notOursSeenAt = 0;

  protected readonly live = computed(() => this.state() === 'starting' || this.state() === 'scanning');
  protected readonly isError = computed(() => !this.live() || this.notOurs());
  protected readonly canRetry = computed(() => !this.live() && this.state() !== 'insecure' && this.state() !== 'unsupported');
  readonly message = computed(() =>
    this.state() === 'scanning' && this.notOurs()
      ? (this.request?.rejected ?? translate(this.i18n.lang(), 'qr.notOurs'))
      : this.messages()[this.state()],
  );

  private stream: MediaStream | null = null;
  private decoder: Promise<FrameDecoder> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every stop: async steps of an older start see it changed and back out. */
  private run = 0;
  private destroyed = false;

  constructor() {
    afterNextRender(() => void this.start());
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stop();
  }

  retry(): void {
    void this.start();
  }

  typeInstead(): void {
    this.stop();
    this.ref?.close(SCAN_TYPE_INSTEAD);
  }

  private async start(): Promise<void> {
    this.stop();
    if (this.destroyed) return;
    const run = this.run;
    this.notOurs.set(false);
    this.state.set('starting');

    const media = this.win.navigator?.mediaDevices;
    if (typeof media?.getUserMedia !== 'function') {
      // Plain http on a LAN address: browsers hide the camera API entirely.
      this.state.set(this.win.isSecureContext === false ? 'insecure' : 'unsupported');
      return;
    }

    // Load the decoder alongside the camera prompt; a failed import may be retried.
    const decoder = (this.decoder ??= this.loadDecoder(this.win));
    decoder.catch(() => (this.decoder = null));

    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (err) {
      if (run === this.run) this.state.set(cameraErrorState(err));
      return;
    }
    if (run !== this.run) {
      stopTracks(stream);
      return;
    }
    this.stream = stream;
    const video = this.video()?.nativeElement;
    if (video) {
      video.srcObject = stream;
      void video.play()?.catch(() => undefined);
    }

    let decode: FrameDecoder;
    try {
      decode = await decoder;
    } catch {
      if (run === this.run) {
        this.stop();
        this.state.set('decoder');
      }
      return;
    }
    if (run !== this.run) return;
    this.state.set('scanning');
    this.scheduleScan(run, decode);
  }

  private scheduleScan(run: number, decode: FrameDecoder): void {
    this.timer = setTimeout(() => void this.scan(run, decode), SCAN_INTERVAL_MS);
  }

  private async scan(run: number, decode: FrameDecoder): Promise<void> {
    this.timer = null;
    let values: string[] = [];
    const video = this.video()?.nativeElement;
    try {
      if (video) values = await decode(video);
    } catch {
      /* frame not ready yet: try the next one */
    }
    if (run !== this.run) return;
    if (this.request) {
      const value = values.find((v) => this.request!.accept(v));
      if (value !== undefined) {
        this.stop();
        this.ref?.close({ scanned: value } satisfies ScanResult);
        return;
      }
    }
    for (const value of this.request ? [] : values) {
      const code = parseScannedCode(value, this.doc.baseURI);
      if (code) {
        this.joinRoom(code);
        return;
      }
    }
    if (values.length) {
      this.notOurs.set(true);
      this.notOursSeenAt = Date.now();
    } else if (this.notOurs() && Date.now() - this.notOursSeenAt >= NOT_OURS_CLEAR_MS) {
      this.notOurs.set(false);
    }
    this.scheduleScan(run, decode);
  }

  private joinRoom(code: string): void {
    this.stop();
    this.ref?.close();
    void this.router.navigateByUrl(joinPath(code));
  }

  /** Stops the camera and the scan loop. Safe to call any number of times. */
  private stop(): void {
    this.run++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.stream) stopTracks(this.stream);
    this.stream = null;
    const video = this.video()?.nativeElement;
    if (video) video.srcObject = null;
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
