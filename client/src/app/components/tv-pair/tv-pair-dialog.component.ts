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
import { I18nService } from '../../i18n/i18n.service';
import { TPipe, TnPipe } from '../../i18n/t.pipe';

export interface TvPairData {
  roomCode: string;
}

/**
 * Host: "Show on TV". The TV (any browser at `<app>/tv`) shows a QR and a
 * code; scan it or type it here. Also stops showing the room on every TV.
 */
@Component({
  selector: 'app-tv-pair-dialog',
  imports: [TPipe, TnPipe, DialogShellComponent, FieldComponent, FieldInputDirective, FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .tvp{display:flex;flex-direction:column;gap:var(--s-3)}
    .tvp__url{font-weight:700;word-break:break-all}
    .tvp__on{margin:0;font-weight:700;color:var(--green-text)}
    .tvp__row{display:flex;gap:var(--s-2);align-items:flex-end}.tvp__row app-field{flex:1}
  `,
  template: `
    <app-dialog-shell closable [heading]="'tvp.title' | t" icon="devices">
      {{ 'tvp.openBefore' | t }} <span class="tvp__url">{{ tvUrl }}</span> {{ 'tvp.openAfter' | t }}
      <div dialogExtra class="tvp">
        @if (screens() > 0) {
          <p class="tvp__on js-tv-on" role="status">📺 {{ 'tvp.showing' | tn: screens() }}</p>
        }
        <button type="button" class="btn btn--primary js-tv-scan" (click)="scan()" [disabled]="busy()"><svg icon="qr"></svg>{{ 'tvp.scan' | t }}</button>
        <form class="tvp__row" (ngSubmit)="pairTyped()">
          <app-field [label]="'tvp.typeCode' | t" [error]="error()">
            <input #codeInput fieldInput class="js-tv-code-input" name="tvCode" maxlength="9" autocapitalize="characters" autocomplete="off"
                   spellcheck="false" [(ngModel)]="typed" />
          </app-field>
          <button type="submit" class="btn js-tv-pair" [disabled]="busy()">{{ 'tvp.pair' | t }}</button>
        </form>
      </div>
      @if (screens() > 0) {
        <button dialogAction type="button" class="btn btn--danger js-tv-stop" (click)="stop()" [disabled]="busy()">{{ 'tvp.stop' | t }}</button>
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
  private readonly i18n = inject(I18nService);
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
      heading: this.i18n.t('tvp.scanTitle'),
      intro: this.i18n.t('tvp.scanIntro'),
      prompt: this.i18n.t('tvp.scanPrompt'),
      accept: (value) => parseTvScan(value, this.doc.baseURI) !== null,
      rejected: this.i18n.t('tvp.rejected'),
      insteadLabel: this.i18n.t('qr.typeInstead'),
      instead: this.i18n.t('tvp.insteadTv'),
    });
    const code = typeof outcome === 'object' ? parseTvScan(outcome.scanned, this.doc.baseURI) : null;
    if (code) await this.pair(code);
    else if (outcome === 'type' || outcome === 'unavailable') this.codeInput()?.nativeElement.focus();
  }

  protected async pairTyped(): Promise<void> {
    const code = normalizeTvCode(this.typed);
    if (!code) {
      this.error.set(this.i18n.t('tvp.typeHint'));
      return;
    }
    await this.pair(code);
  }

  protected async stop(): Promise<void> {
    this.busy.set(true);
    const ack = await this.host.unpair(this.data.roomCode);
    this.busy.set(false);
    if (ack.ok) {
      this.toasts.info(this.i18n.t('tvp.stopped'), { icon: 'devices' });
      this.ref.close();
    } else this.error.set(this.i18n.tr(ack.error ?? "Couldn't stop showing on TV."));
  }

  private async pair(code: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    const ack = await this.host.pair(this.data.roomCode, code);
    this.busy.set(false);
    if (ack.ok) {
      this.toasts.success(this.i18n.t('tvp.shown'), { icon: 'devices' });
      this.ref.close();
    } else this.error.set(this.i18n.tr(ack.error ?? "That TV code didn't work."));
  }
}

export function openTvPairDialog(dialogs: AppDialog, roomCode: string): void {
  dialogs.open<void, TvPairData>(TvPairDialogComponent, { data: { roomCode } });
}
