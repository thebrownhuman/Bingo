import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { IconComponent } from '../../ui/icon.component';
import { TPipe } from '../../i18n/t.pipe';

export interface HowToPlayData {
  /** This room's rules in one line (turn time, bots), when opened from a room. */
  rules?: string | null;
}

/**
 * Plain-language rules, opened from the lobby top bar and the room menu. From a
 * room it also shows that room's own rules, such as the turn time, which phones
 * have no room for on the play screen.
 */
@Component({
  selector: 'app-how-to-play',
  imports: [TPipe, DialogShellComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell wide closable [heading]="'common.howToPlay' | t">
      @if (rules) {
        <p class="notice js-room-rules"><svg icon="info" /><span><b>{{ 'htp.thisRoom' | t }}</b> · {{ rules }}</span></p>
      }
      <ol class="steps">
        <li><span><b>{{ 'htp.s1h' | t }}</b><p>{{ 'htp.s1' | t }}</p></span></li>
        <li><span><b>{{ 'htp.s2h' | t }}</b><p>{{ 'htp.s2' | t }}</p></span></li>
        <li><span><b>{{ 'htp.s3h' | t }}</b><p>{{ 'htp.s3' | t }}</p></span></li>
        <li><span><b>{{ 'htp.s4h' | t }}</b><p>{{ 'htp.s4' | t }}</p><p class="js-htp-pattern">{{ 'htp.s4p' | t }}</p></span></li>
        <li><span><b>{{ 'htp.s5h' | t }}</b><p>{{ 'htp.s5' | t }}</p></span></li>
        <li><span><b>{{ 'htp.s6h' | t }}</b><p>{{ 'htp.s6' | t }}</p></span></li>
      </ol>
      <button dialogAction type="button" class="btn btn--primary btn--block" (click)="ref.close()">{{ 'htp.gotIt' | t }}</button>
    </app-dialog-shell>
  `,
})
export class HowToPlayComponent {
  protected readonly ref = inject(DialogRef);
  protected readonly rules = inject<HowToPlayData | null>(DIALOG_DATA, { optional: true })?.rules ?? null;
}

export function openHowToPlay(dialogs: AppDialog, rules: string | null = null): void {
  dialogs.open<unknown, HowToPlayData>(HowToPlayComponent, { data: { rules } });
}
