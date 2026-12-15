import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { BotLevel } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { BOT_LEVELS } from '../shared/bots';
import { TPipe } from '../../i18n/t.pipe';

export interface BotLevelDialogData {
  heading: string;
  body: string;
  confirmLabel: string;
}

/** Pick a practice bot's level. Closes with the level, or undefined when cancelled. */
@Component({
  selector: 'app-bot-level-dialog',
  imports: [TPipe, DialogShellComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell closable icon="bolt" [heading]="data.heading">
      {{ data.body }}
      <fieldset dialogExtra class="levels">
        <legend class="vh">{{ 'bld.legend' | t }}</legend>
        @for (l of levels; track l.level) {
          <label class="level" [class.is-on]="level() === l.level">
            <input type="radio" name="bot-level" [value]="l.level" [checked]="level() === l.level" (change)="level.set(l.level)" />
            <span><b>{{ l.labelKey | t }}</b><small>{{ l.detailKey | t }}</small></span>
          </label>
        }
      </fieldset>
      <button dialogAction type="button" class="btn js-cancel" (click)="ref.close()">{{ 'common.cancel' | t }}</button>
      <button dialogAction type="button" class="btn btn--primary js-confirm" (click)="ref.close(level())">{{ data.confirmLabel }}</button>
    </app-dialog-shell>
  `,
})
export class BotLevelDialogComponent {
  protected readonly ref = inject<DialogRef<BotLevel>>(DialogRef);
  protected readonly data = inject<BotLevelDialogData>(DIALOG_DATA);
  protected readonly levels = BOT_LEVELS;
  protected readonly level = signal<BotLevel>('easy');
}

/** Opens the picker and resolves with the chosen level (undefined when cancelled). */
export function pickBotLevel(dialogs: AppDialog, data: BotLevelDialogData): Promise<BotLevel | undefined> {
  const ref = dialogs.open<BotLevel, BotLevelDialogData>(BotLevelDialogComponent, { data });
  return new Promise((resolve) => ref.closed.subscribe((level) => resolve(level)));
}
