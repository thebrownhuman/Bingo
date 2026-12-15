import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DialogShellComponent } from './dialog-shell.component';
import { IconComponent, IconName } from './icon.component';
import { TPipe, TrPipe } from '../i18n/t.pipe';

export interface ConfirmOptions {
  title: string;
  body: string;
  confirmLabel: string;
  /** `null` hides Cancel: a notice with a single OK-style button. */
  cancelLabel?: string | null;
  icon?: IconName;
  /** Icon inside the confirm button. */
  confirmIcon?: IconName;
  /** End game, Remove player, Quit, Leave: alertdialog + outlined red confirm, focus on Cancel. */
  destructive?: boolean;
  /** Quiet (info) icon tone, for notices. */
  quiet?: boolean;
}

/** Yes/no dialog used by {@link AppDialog.confirm}. */
@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  imports: [TPipe, TrPipe, DialogShellComponent, IconComponent],
  template: `
    <app-dialog-shell center [heading]="data.title | tr" [icon]="data.icon ?? null" [tone]="data.destructive ? 'danger' : data.quiet ? 'quiet' : 'default'">
      {{ data.body | tr }}
      @if (data.cancelLabel !== null) {
        <button dialogAction type="button" class="btn js-cancel" (click)="ref.close(false)">{{ data.cancelLabel ? (data.cancelLabel | tr) : ('common.cancel' | t) }}</button>
      }
      <button dialogAction type="button" class="btn js-confirm" [class.btn--danger]="data.destructive"
              [class.btn--primary]="!data.destructive" (click)="ref.close(true)">
        @if (data.confirmIcon; as name) {<svg [icon]="name"></svg>}{{ data.confirmLabel | tr }}
      </button>
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmDialogComponent {
  protected readonly data = inject<ConfirmOptions>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
}
