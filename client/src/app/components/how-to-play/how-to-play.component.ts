import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { AppDialog } from '../../ui/app-dialog.service';

/** Plain-language rules, opened from the lobby top bar and the room menu. */
@Component({
  selector: 'app-how-to-play',
  imports: [DialogShellComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell wide closable heading="How to play">
      <ol class="steps">
        <li><span><b>Get 2 to 8 players in a room</b><p>Anyone the admin added can host. Share the 4-character code, link or QR.</p></span></li>
        <li><span><b>Arrange your board</b><p>Numbers 1 to 25 on a 5×5 grid. Tap two to swap, drag, or shuffle. Then tap I'm ready.</p></span></li>
        <li><span><b>Take turns calling</b><p>You get 30 seconds to call any number. Everyone crosses it off their board. Run out of time and one is called for you.</p></span></li>
        <li><span><b>Finish lines, spell BINGO</b><p>Each full row, column or diagonal earns a letter. Five lines wins. Same call, two boards done? You share the win.</p></span></li>
        <li><span><b>Phone locked? You stay in</b><p>After 30 seconds you show as Away and your turns are called for you. Come back any time and you can still win. Before the game starts, you have 30 seconds to come back.</p></span></li>
        <li><span><b>Host tools</b><p>The host can remove a player and end a game early. An ended game has no winner and goes back to setup.</p></span></li>
      </ol>
      <button dialogAction type="button" class="btn btn--primary btn--block" (click)="ref.close()">Got it</button>
    </app-dialog-shell>
  `,
})
export class HowToPlayComponent {
  protected readonly ref = inject(DialogRef);
}

export function openHowToPlay(dialogs: AppDialog): void {
  dialogs.open(HowToPlayComponent);
}
