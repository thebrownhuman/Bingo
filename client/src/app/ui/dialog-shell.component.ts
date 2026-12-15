import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { IconComponent, IconName } from './icon.component';
import { TPipe } from '../i18n/t.pipe';

let nextShellId = 0;

/**
 * The look of every dialog (`.dialog`: bottom sheet under 880 px, centred above).
 * CDK Dialog (opened through {@link AppDialog}) supplies the focus trap, focus
 * restore, Esc, the scrim and `role`/`aria-modal`; the shell renders the icon,
 * title (`aria-labelledby`), body text (`aria-describedby`), extra content and actions:
 *
 *   <app-dialog-shell heading="Leave the party?" icon="door" tone="danger" center>
 *     Short description.
 *     <div dialogExtra>…</div>
 *     <button dialogAction class="btn js-cancel">Cancel</button>
 *   </app-dialog-shell>
 */
@Component({
  selector: 'app-dialog-shell',
  standalone: true,
  imports: [TPipe, IconComponent],
  template: `
    @if (closable()) {
      <button type="button" class="icon-btn icon-btn--plain dialog__x" [attr.aria-label]="'common.close' | t" (click)="close()">
        <svg icon="x"></svg>
      </button>
    }
    @if (icon(); as name) {
      <div class="dialog__icon" [class.dialog__icon--danger]="tone() === 'danger'"
           [class.dialog__icon--quiet]="tone() === 'quiet'" aria-hidden="true"><svg [icon]="name"></svg></div>
    }
    <h2 class="dialog__title" [id]="titleId" tabindex="-1">{{ heading() }}</h2>
    <div class="dialog__body" [id]="bodyId"><ng-content /></div>
    <ng-content select="[dialogExtra]" />
    <div class="dialog__actions"><ng-content select="[dialogAction]" /></div>`,
  host: {
    class: 'dialog',
    '[class.dialog--center]': 'center()',
    '[class.dialog--wide]': 'wide()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DialogShellComponent {
  readonly heading = input.required<string>();
  readonly icon = input<IconName | null>(null);
  readonly tone = input<'default' | 'danger' | 'quiet'>('default');
  readonly center = input(false, { transform: (v: boolean | '') => v === '' || v });
  readonly wide = input(false, { transform: (v: boolean | '') => v === '' || v });
  readonly closable = input(false, { transform: (v: boolean | '') => v === '' || v });

  private readonly ref = inject(DialogRef, { optional: true });
  private readonly fallbackId = `dlg-shell-${++nextShellId}`;
  readonly titleId = this.ref?.config.ariaLabelledBy ?? `${this.fallbackId}-title`;
  readonly bodyId = this.ref?.config.ariaDescribedBy ?? `${this.fallbackId}-body`;

  close(): void {
    this.ref?.close();
  }
}
