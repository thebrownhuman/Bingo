import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DOCUMENT, Injectable, booleanAttribute, computed, effect, inject, input, signal } from '@angular/core';
import { buildJoinLink, copyText, shareOrCopy, ShareNavigator } from '../../core/invite';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

/** Quiet-zone modules around the QR code: the 4 the QR spec asks for, all white (the card adds padding too). */
const QR_MARGIN = 4;

export interface QrSvg {
  /** viewBox for the `<svg>`. */
  viewBox: string;
  /** One path with a 1×1 square per dark module. */
  path: string;
}

/** Copy, share and QR for a room's join link; feedback goes to toasts. */
@Injectable({ providedIn: 'root' })
export class InviteActions {
  private readonly doc = inject(DOCUMENT);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);
  private readonly nav: ShareNavigator = (this.doc.defaultView?.navigator ?? {}) as ShareNavigator;

  link(code: string): string {
    return buildJoinLink(this.doc.baseURI, code);
  }

  async copyLink(code: string): Promise<void> {
    const link = this.link(code);
    const ok = await copyText(link, this.nav, this.doc);
    if (ok) this.toasts.success(this.i18n.t('inv.copied'));
    else this.toasts.warn(this.i18n.t('inv.copyFail'), { detail: link });
  }

  async share(code: string): Promise<void> {
    const link = this.link(code);
    const result = await shareOrCopy(
      { title: this.i18n.t('inv.shareTitle'), text: this.i18n.t('inv.shareText', { code }), url: link },
      this.nav,
      this.doc,
    );
    if (result === 'copied') this.toasts.success(this.i18n.t('inv.copied'));
    else if (result === 'failed') this.toasts.warn(this.i18n.t('inv.shareFail'), { detail: this.i18n.t('inv.sendLink', { link }) });
  }

  /** The QR encoder loads on first use, keeping it out of the main bundle. Null if it can't be drawn. */
  async qr(text: string): Promise<QrSvg | null> {
    try {
      const { default: qrcode } = await import('qrcode-generator');
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount();
      let path = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
      }
      const size = n + QR_MARGIN * 2;
      return { viewBox: `${-QR_MARGIN} ${-QR_MARGIN} ${size} ${size}`, path };
    } catch {
      return null;
    }
  }

  openDialog(dialogs: AppDialog, code: string): void {
    dialogs.open(InviteDialogComponent, { data: code });
  }
}

/** Draws the join-link QR as crisp SVG; always dark on white so scanners get the contrast in both themes. */
@Component({
  selector: 'app-invite-qr',
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (qr(); as q) {
      <div class="qr js-qr" [class.qr--lg]="large()" [attr.data-qr-text]="link()">
        <svg [attr.viewBox]="q.viewBox" role="img" [attr.aria-label]="'inv.qrLabel' | t: { code: code() }"
             shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg>
      </div>
    } @else if (failed()) {
      <p class="sm muted">{{ 'inv.qrFail' | t }}</p>
    }
  `,
  host: { style: 'display:contents' },
})
export class InviteQrComponent {
  readonly code = input.required<string>();
  readonly large = input(false, { transform: booleanAttribute });
  private readonly invite = inject(InviteActions);
  /** The exact text encoded, also on `data-qr-text` so tests can check it without decoding. */
  protected readonly link = computed(() => this.invite.link(this.code()));
  protected readonly qr = signal<QrSvg | null>(null);
  protected readonly failed = signal(false);

  constructor() {
    effect(() => {
      const link = this.link();
      void this.invite.qr(link).then((qr) => {
        if (link !== this.link()) return;
        this.qr.set(qr);
        this.failed.set(!qr);
      });
    });
  }
}

/** Big room code: one tile per character, read out as separate characters. */
@Component({
  selector: 'app-room-code',
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="code" [class.code--lg]="large()" role="img" [attr.aria-label]="'inv.codeLabel' | t: { code: spaced() }">
      @for (ch of chars(); track $index) {<span>{{ ch }}</span>}
    </div>
  `,
  host: { style: 'display:contents' },
})
export class RoomCodeComponent {
  readonly code = input.required<string>();
  readonly large = input(false, { transform: booleanAttribute });
  protected readonly chars = computed(() => this.code().split(''));
  protected readonly spaced = computed(() => this.chars().join(' '));
}

/** Side card while players gather (wide screens): code, link, copy/share and the QR. */
@Component({
  selector: 'app-room-invite',
  imports: [TPipe, IconComponent, InviteQrComponent, RoomCodeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card invite" aria-labelledby="invite-h">
      <h2 class="card__title" id="invite-h">{{ 'inv.title' | t }}</h2>
      <p class="card__sub">{{ 'inv.sub' | t }}</p>
      <app-room-code [code]="code()" />
      <div class="field">
        <label class="field__label" for="invite-link">{{ 'inv.link' | t }}</label>
        <input class="field__input" id="invite-link" type="text" [value]="link()" readonly (focus)="select($event)" />
      </div>
      <div class="invite-acts">
        <button type="button" class="btn btn--sm" (click)="invite.copyLink(code())"><svg icon="copy"></svg>{{ 'room.copyLink' | t }}</button>
        <button type="button" class="btn btn--sm" (click)="invite.share(code())"><svg icon="share"></svg>{{ 'common.share' | t }}</button>
        <button type="button" class="btn btn--sm invite-acts__wide js-show-qr" (click)="invite.openDialog(dialogs, code())"><svg icon="qr"></svg>{{ 'inv.showQr' | t }}</button>
      </div>
      <app-invite-qr [code]="code()" />
    </section>
  `,
  host: { style: 'display:contents' },
})
export class RoomInviteComponent {
  /** The 4-character room code. */
  readonly code = input.required<string>();
  protected readonly invite = inject(InviteActions);
  protected readonly dialogs = inject(AppDialog);
  protected readonly link = computed(() => this.invite.link(this.code()));

  protected select(event: FocusEvent): void {
    (event.target as HTMLInputElement).select();
  }
}

/**
 * "Invite to 7K4P": the big QR (scan with "Scan to join" or any phone camera)
 * with the code in big type under it, plus copy/share. From the invite card,
 * the mobile invite row, open seats, the header and the room menu.
 */
@Component({
  selector: 'app-invite-dialog',
  imports: [TPipe, DialogShellComponent, IconComponent, InviteQrComponent, RoomCodeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell center closable [heading]="'inv.inviteTo' | t: { code }">
      {{ 'inv.sub' | t }}
      <div dialogExtra class="invite-dialog__qr js-invite-dialog"><app-invite-qr [code]="code" large /><app-room-code [code]="code" large /></div>
      <button dialogAction type="button" class="btn" (click)="invite.copyLink(code)"><svg icon="copy"></svg>{{ 'room.copyLink' | t }}</button>
      <button dialogAction type="button" class="btn btn--primary" (click)="invite.share(code)"><svg icon="share"></svg>{{ 'common.share' | t }}</button>
    </app-dialog-shell>
  `,
})
export class InviteDialogComponent {
  protected readonly code = inject<string>(DIALOG_DATA);
  protected readonly invite = inject(InviteActions);
  protected readonly ref = inject(DialogRef);
}
