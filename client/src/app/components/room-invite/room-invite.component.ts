import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { buildJoinLink, copyText, shareOrCopy, ShareNavigator } from '../../core/invite';

/** Pixels per QR module and quiet-zone modules around the code. */
const QR_SCALE = 6;
const QR_MARGIN = 4;

/**
 * Invite row under the room code while players gather: copy the code, share
 * a join link (native share sheet, else copy), and an on-demand QR of that
 * link. The QR encoder is loaded only when the QR is first opened.
 */
@Component({
  selector: 'app-room-invite',
  standalone: true,
  imports: [ButtonsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-invite.component.html',
  styleUrl: './room-invite.component.css',
})
export class RoomInviteComponent {
  /** The 4-character room code. */
  readonly code = input.required<string>();
  /** True when nobody else has joined yet — shows the "waiting for friends" hint. */
  readonly alone = input(false);

  private readonly doc = inject(DOCUMENT);
  private readonly nav: ShareNavigator = (this.doc.defaultView?.navigator ?? {}) as ShareNavigator;
  readonly link = computed(() => buildJoinLink(this.doc.baseURI, this.code()));
  readonly qrOpen = signal(false);
  readonly qrFailed = signal(false);
  /** Short confirmation read out and shown after copy/share ("Code copied"). */
  readonly status = signal('');
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('qrCanvas');
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.statusTimer && clearTimeout(this.statusTimer));
    effect(() => {
      const el = this.canvas()?.nativeElement;
      const link = this.link();
      if (el && this.qrOpen()) void this.drawQr(el, link);
    });
  }

  async copyCode(): Promise<void> {
    const ok = await copyText(this.code(), this.nav, this.doc);
    this.flashStatus(ok ? 'Code copied' : `Couldn't copy — the code is ${this.code()}`);
  }

  async share(): Promise<void> {
    const result = await shareOrCopy(
      { title: 'Join my Bingo party', text: `Join my Bingo party — room ${this.code()}`, url: this.link() },
      this.nav,
      this.doc,
    );
    if (result === 'copied') this.flashStatus('Invite link copied');
    else if (result === 'failed') this.flashStatus(`Couldn't share — send this link: ${this.link()}`);
  }

  toggleQr(): void {
    this.qrOpen.update((open) => !open);
  }

  private flashStatus(message: string): void {
    this.status.set(message);
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => this.status.set(''), 4000);
  }

  private async drawQr(canvas: HTMLCanvasElement, text: string): Promise<void> {
    try {
      const { default: qrcode } = await import('qrcode-generator');
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const modules = qr.getModuleCount();
      const size = (modules + QR_MARGIN * 2) * QR_SCALE;
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      // Always dark-on-white, whatever the theme: scanners need the contrast.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < modules; r++) {
        for (let c = 0; c < modules; c++) {
          if (qr.isDark(r, c)) ctx.fillRect((c + QR_MARGIN) * QR_SCALE, (r + QR_MARGIN) * QR_SCALE, QR_SCALE, QR_SCALE);
        }
      }
      this.qrFailed.set(false);
    } catch {
      this.qrFailed.set(true);
    }
  }
}
