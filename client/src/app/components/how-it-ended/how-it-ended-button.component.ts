import { ChangeDetectionStrategy, Component, DestroyRef, inject, input } from '@angular/core';
import { CallRecord, PublicPlayer, WinPattern, YourReplay } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import { IconComponent } from '../../ui/icon.component';
import { openHowItEnded } from './how-it-ended.component';
import { TPipe } from '../../i18n/t.pipe';

/**
 * The game-over screen's "How it ended" button: opens the replay of my own
 * board with the coach (see HowItEndedComponent). Shown once there were
 * calls and I was seated. The replay belongs to this game, so it closes when
 * this screen goes (a new round, or leaving the room).
 */
@Component({
  selector: 'app-how-it-ended-button',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  template: `
    @if (calls().length && meId()) {
      <button type="button" class="btn btn--sm js-how" (click)="open()"><svg icon="replay" />{{ 'hie.title' | t }}</button>
    }
  `,
})
export class HowItEndedButtonComponent {
  readonly players = input.required<PublicPlayer[]>();
  readonly calls = input<CallRecord[]>([]);
  readonly winnerUserIds = input<string[]>([]);
  /** Who completed the winning lines (5, or 6 on 6x6) (teams: the finishing teammates); null means the winners. */
  readonly finisherUserIds = input<string[] | null>(null);
  readonly meId = input<string | null>(null);
  /** My own board's history (sent to me alone once the game is over); null from an older server. */
  readonly replay = input<YourReplay | null>(null);
  readonly yourLayout = input<(number | null)[]>([]);
  /** The room's winning shape (Classic by default). */
  readonly pattern = input<WinPattern>('classic');

  private readonly dialogs = inject(AppDialog);
  private close: (() => void) | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.close?.());
  }

  open(): void {
    const ref = openHowItEnded(this.dialogs, {
      players: this.players(),
      calls: this.calls(),
      winnerUserIds: this.winnerUserIds(),
      finisherUserIds: this.finisherUserIds() ?? undefined,
      meId: this.meId(),
      replay: this.replay(),
      yourLayout: this.yourLayout(),
      pattern: this.pattern(),
    });
    this.close = () => ref.close();
  }
}
