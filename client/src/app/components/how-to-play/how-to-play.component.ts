import { ChangeDetectionStrategy, Component, output } from '@angular/core';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { DialogModule } from '@progress/kendo-angular-dialog';

/** Plain-language rules, opened from the lobby. */
@Component({
  selector: 'app-how-to-play',
  standalone: true,
  imports: [ButtonsModule, DialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <kendo-dialog (close)="closed.emit()" [width]="400" [maxHeight]="'90dvh'">
      <div class="how" role="document" aria-labelledby="how-title">
        <h2 id="how-title" class="headline-md">How to play</h2>
        <ol>
          <li><strong>Get a party together.</strong> One person creates a party and shares the 4-character room code (or the link / QR). A game needs 2 to 8 players.</li>
          <li><strong>Arrange your board.</strong> Everyone gets the numbers 1 to 25 on a 5×5 grid. Tap two numbers to swap them, drag them, or hit Randomize. Press Ready when you like it.</li>
          <li><strong>Take turns calling.</strong> On your turn, tap any number on your board that hasn't been called yet. Everyone marks that number on their own board.</li>
          <li><strong>Watch the clock.</strong> Each turn has 30 seconds. If time runs out, a random uncalled number is called for you and play moves on.</li>
          <li><strong>Make lines.</strong> A line is a full row, a full column, or one of the two diagonals, with all 5 numbers called.</li>
          <li><strong>Win with 5 lines.</strong> The first to complete 5 lines wins. If several players reach 5 lines on the same call, they all win together.</li>
          <li><strong>Lost connection?</strong> Just reopen the app. During a game you stay in: after 30 seconds you're shown as away and your turns are called for you, and you can still win when you're back. Before the game starts, you have 30 seconds to come back or you're removed from the party.</li>
        </ol>
        <button kendoButton themeColor="primary" [rounded]="'large'" (click)="closed.emit()">Got it</button>
      </div>
    </kendo-dialog>
  `,
  styles: `
    .how {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    ol {
      margin: 0;
      padding-left: 1.25rem;
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-size: 14px;
      line-height: 1.45;
      color: var(--on-surface);
    }
  `,
})
export class HowToPlayComponent {
  readonly closed = output<void>();
}
