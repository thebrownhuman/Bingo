import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DOCUMENT, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { normalizeTvCode, parseTvScan } from '../../core/tv';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { scanFor } from '../qr-scanner/open-qr-scanner';
import { TvHostService } from './tv-host.service';

export interface TvPairData {
  roomCode: string;
}

/**
 * Host: "Show on TV". The TV (any browser at `<app>/tv`) shows a QR and a
 * code; scan it or type it here. Also stops showing the room on every TV.
 */
@Component({
  selector: 'app-tv-pair-dialog',
  imports: [DialogShellComponent, FieldComponent, FieldInputDirective, FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .tvp{display:flex;flex-direction:column;gap:var(--s-3)}
    .tvp__url{font-weight:700;word-break:break-all}
    .tvp__on{margin:0;font-weight:700;color:var(--green-text)}
    .tvp__row{display:flex;gap:var(--s-2);align-items:flex-end}.tvp__row app-field{flex:1}
  `,
  template: `
    <app-dialog-shell closable heading="Show on TV" icon="devices">
      On the TV or big screen, open <span class="tvp__url">{{ tvUrl }}</span> — then scan its code here.
      <div dialogExtra class="tvp">
        @if (screens() > 0) {
          <p class="tvp__on js-tv-on" role="status">📺 Showing on {{ screens() }} {{ screens() === 1 ? 'TV' : 'TVs' }}</p>
        }
        <button type="button" class="btn btn--primary js-tv-scan" (click)="scan()" [disabled]="busy()"><svg icon="qr"></svg>Scan the TV's code</button>
        <form class="tvp__row" (ngSubmit)="pairTyped()">
          <app-field label="Or type the code on the TV" [error]="error()">
            <input #codeInput fieldInput class="js-tv-code-input" name="tvCode" maxlength="9" autocapitalize="characters" autocomplete="off"
                   spellcheck="false" [(ngModel)]="typed" />
          </app-field>
          <button type="submit" class="btn js-tv-pair" [disabled]="busy()">Pair</button>
        </form>
      </div>
      @if (screens() > 0) {
        <button dialogAction type="button" class="btn btn--danger js-tv-stop" (click)="stop()" [disabled]="busy()">Stop showing on TV</button>
      }
    </app-dialog-shell>
  `,
})
export class TvPairDialogComponent {
  private readonly data = inject<TvPairData>(DIALOG_DATA);
  private readonly ref = inject(DialogRef);
  private readonly host = inject(TvHostService);
  private readonly dialogs = inject(AppDialog);
  private readonly toasts = inject(ToastService);
  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');

  private readonly doc = inject(DOCUMENT);
  protected readonly tvUrl = new URL('tv', this.doc.baseURI).toString().replace(/^https?:\/\//, '');
  protected readonly screens = computed(() => this.host.screens(this.data.roomCode));
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected typed = '';

  constructor() {
    void this.host.refresh(this.data.roomCode);
  }

  protected async scan(): Promise<void> {
    const outcome = await scanFor(this.dialogs, {
      heading: 'Scan the TV',
      intro: 'Scan the QR code on the TV to show this room there.',
      prompt: 'Point your camera at the QR code on the TV.',
      accept: (value) => parseTvScan(value, this.doc.baseURI) !== null,
      rejected: "That's not a Bingo TV code. Point at the QR code on the TV.",
      insteadLabel: 'Type the code instead',
      instead: 'type the TV code instead',
    });
    const code = typeof outcome === 'object' ? parseTvScan(outcome.scanned, this.doc.baseURI) : null;
    if (code) await this.pair(code);
    else if (outcome === 'type' || outcome === 'unavailable') this.codeInput()?.nativeElement.focus();
  }

  protected async pairTyped(): Promise<void> {
    const code = normalizeTvCode(this.typed);
    if (!code) {
      this.error.set('Type the 8 letters and numbers shown on the TV.');
      return;
    }
    await this.pair(code);
  }

  protected async stop(): Promise<void> {
    this.busy.set(true);
    const ack = await this.host.unpair(this.data.roomCode);
    this.busy.set(false);
    if (ack.ok) {
      this.toasts.info('Stopped showing on TV', { icon: 'devices' });
      this.ref.close();
    } else this.error.set(ack.error ?? "Couldn't stop showing on TV.");
  }

  private async pair(code: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    const ack = await this.host.pair(this.data.roomCode, code);
    this.busy.set(false);
    if (ack.ok) {
      this.toasts.success('Showing on TV', { icon: 'devices' });
      this.ref.close();
    } else this.error.set(ack.error ?? "That TV code didn't work.");
  }
}

export function openTvPairDialog(dialogs: AppDialog, roomCode: string): void {
  dialogs.open<void, TvPairData>(TvPairDialogComponent, { data: { roomCode } });
}
