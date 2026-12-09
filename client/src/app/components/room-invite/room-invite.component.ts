import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DOCUMENT, Injectable, booleanAttribute, computed, effect, inject, input, signal } from '@angular/core';
import { buildJoinLink, copyText, shareOrCopy, ShareNavigator } from '../../core/invite';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { AppDialog } from '../../ui/app-dialog.service';

/** Quiet-zone modules around the QR code (the white card adds padding too). */
const QR_MARGIN = 2;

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
  private readonly nav: ShareNavigator = (this.doc.defaultView?.navigator ?? {}) as ShareNavigator;

  link(code: string): string {
    return buildJoinLink(this.doc.baseURI, code);
  }

  async copyLink(code: string): Promise<void> {
    const link = this.link(code);
    const ok = await copyText(link, this.nav, this.doc);
    if (ok) this.toasts.success('Invite link copied');
    else this.toasts.warn("Couldn't copy the link", { detail: link });
  }

  async share(code: string): Promise<void> {
    const link = this.link(code);
    const result = await shareOrCopy(
      { title: 'Join my Bingo party', text: `Join my Bingo party — room ${code}`, url: link },
      this.nav,
      this.doc,
    );
    if (result === 'copied') this.toasts.success('Invite link copied');
    else if (result === 'failed') this.toasts.warn("Couldn't share", { detail: `Send this link: ${link}` });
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
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (qr(); as q) {
      <div class="qr" [class.qr--lg]="large()">
        <svg [attr.viewBox]="q.viewBox" role="img" [attr.aria-label]="'QR code for the invite link to room ' + code()"
             shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg>
      </div>
    } @else if (failed()) {
      <p class="sm muted">Couldn't draw the QR code. Share the link instead.</p>
    }
  `,
  host: { style: 'display:contents' },
})
export class InviteQrComponent {
  readonly code = input.required<string>();
  readonly large = input(false, { transform: booleanAttribute });
  private readonly invite = inject(InviteActions);
  protected readonly qr = signal<QrSvg | null>(null);
  protected readonly failed = signal(false);

  constructor() {
    effect(() => {
      const link = this.invite.link(this.code());
      void this.invite.qr(link).then((qr) => {
        this.qr.set(qr);
        this.failed.set(!qr);
      });
    });
  }
}

/** Big room code: one tile per character, read out as separate characters. */
@Component({
  selector: 'app-room-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="code" [class.code--lg]="large()" role="img" [attr.aria-label]="'Room code ' + spaced()">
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
  imports: [IconComponent, InviteQrComponent, RoomCodeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card invite" aria-labelledby="invite-h">
      <h2 class="card__title" id="invite-h">Invite friends</h2>
      <p class="card__sub">Share the code or link, or let friends scan the QR.</p>
      <app-room-code [code]="code()" />
      <div class="field">
        <label class="field__label" for="invite-link">Invite link</label>
        <input class="field__input" id="invite-link" type="text" [value]="link()" readonly (focus)="select($event)" />
      </div>
      <div class="invite-acts">
        <button type="button" class="btn btn--sm" (click)="invite.copyLink(code())"><svg icon="copy"></svg>Copy link</button>
        <button type="button" class="btn btn--sm" (click)="invite.share(code())"><svg icon="share"></svg>Share</button>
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
  protected readonly link = computed(() => this.invite.link(this.code()));

  protected select(event: FocusEvent): void {
    (event.target as HTMLInputElement).select();
  }
}

/** "Invite to 7K4P": the big QR plus copy/share, from the mobile invite row, open seats and the room menu. */
@Component({
  selector: 'app-invite-dialog',
  imports: [DialogShellComponent, IconComponent, InviteQrComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell center closable [heading]="'Invite to ' + code">
      Share the code or link, or let friends scan the QR.
      <div dialogExtra class="invite-dialog__qr"><app-invite-qr [code]="code" large /></div>
      <button dialogAction type="button" class="btn" (click)="invite.copyLink(code)"><svg icon="copy"></svg>Copy link</button>
      <button dialogAction type="button" class="btn btn--primary" (click)="invite.share(code)"><svg icon="share"></svg>Share</button>
    </app-dialog-shell>
  `,
})
export class InviteDialogComponent {
  protected readonly code = inject<string>(DIALOG_DATA);
  protected readonly invite = inject(InviteActions);
  protected readonly ref = inject(DialogRef);
}
