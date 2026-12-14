import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { IconComponent } from '../../ui/icon.component';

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
  imports: [DialogShellComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell wide closable heading="How to play">
      @if (rules) {
        <p class="notice js-room-rules"><svg icon="info" /><span><b>This room</b> · {{ rules }}</span></p>
      }
      <ol class="steps">
        <li><span><b>Get 2 to 8 players in a room</b><p>Anyone the admin added can host. Share the 4-character code, link or QR.</p></span></li>
        <li><span><b>Arrange your board</b><p>Numbers 1 to 25 on a 5×5 grid, or 1 to 36 on 6×6 when the host picks the bigger board. Tap two to swap, drag, or shuffle. Then tap I'm ready.</p></span></li>
        <li><span><b>Take turns calling</b><p>You have a set time to call any number: 30 seconds unless the host picks another (10 seconds in a Speed room). Everyone crosses it off their board. Run out of time and one is called for you.</p></span></li>
        <li><span><b>Finish lines, spell BINGO</b><p>Each full row, column or diagonal earns a letter. Five lines wins (six on 6×6). Same call, two boards done? You share the win.</p></span></li>
        <li><span><b>Phone locked? You stay in</b><p>After 30 seconds you show as Away and your turns are called for you. Come back any time and you can still win. Before the game starts, you have 30 seconds to come back.</p></span></li>
        <li><span><b>Host tools</b><p>The host can remove a player and end a game early. An ended game has no winner and goes back to setup.</p></span></li>
      </ol>
      <button dialogAction type="button" class="btn btn--primary btn--block" (click)="ref.close()">Got it</button>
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
