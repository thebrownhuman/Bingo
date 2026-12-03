import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { PublicPlayer } from '../../core/models';
import { initials, joinNames } from '../shared/names';
import { ConfettiComponent } from '../confetti/confetti.component';

export interface Standing {
  player: PublicPlayer;
  rank: number;
  initials: string;
  isWinner: boolean;
  isMe: boolean;
}

/** End-of-game screen: celebration, headline, standings, Play again / Back to lobby. */
@Component({
  selector: 'app-game-over',
  standalone: true,
  imports: [ConfettiComponent],
  templateUrl: './game-over.component.html',
  styleUrl: './game-over.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameOverComponent implements AfterViewInit {
  readonly players = input.required<PublicPlayer[]>();
  readonly winnerUserIds = input<string[]>([]);
  readonly meId = input<string | null>(null);
  readonly isHost = input(false);

  readonly playAgain = output<void>();
  readonly backToLobby = output<void>();

  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly winners = computed(() => {
    const ids = new Set(this.winnerUserIds());
    return this.players().filter((p) => ids.has(p.userId));
  });

  readonly iWon = computed(() => {
    const me = this.meId();
    return me !== null && this.winnerUserIds().includes(me);
  });

  readonly headline = computed(() => {
    const winners = this.winners();
    if (this.iWon()) return winners.length > 1 ? 'You tied for the win!' : 'You won!';
    if (!winners.length) return 'Game over';
    return `${joinNames(winners.map((w) => w.displayName))} won`;
  });

  readonly subline = computed(() => {
    const winners = this.winners();
    if (this.iWon() && winners.length > 1) {
      const others = winners.filter((w) => w.userId !== this.meId()).map((w) => w.displayName);
      return `Shared with ${joinNames(others)}`;
    }
    if (this.iWon()) return 'Bingo! Five lines complete.';
    if (!winners.length) return 'Nobody completed five lines.';
    return 'Better luck next round!';
  });

  readonly standings = computed<Standing[]>(() => {
    const winnerIds = new Set(this.winnerUserIds());
    const me = this.meId();
    const sorted = [...this.players()].sort(
      (a, b) =>
        Number(winnerIds.has(b.userId)) - Number(winnerIds.has(a.userId)) ||
        b.linesCompleted - a.linesCompleted ||
        Number(a.quit) - Number(b.quit) ||
        a.displayName.localeCompare(b.displayName),
    );
    // Competition ranking: equal lines (and equal winner status) share a rank.
    let rank = 0;
    return sorted.map((p, i) => {
      const prev = sorted[i - 1];
      const tied =
        prev &&
        prev.linesCompleted === p.linesCompleted &&
        winnerIds.has(prev.userId) === winnerIds.has(p.userId);
      if (!tied) rank = i + 1;
      return {
        player: p,
        rank,
        initials: initials(p.displayName),
        isWinner: winnerIds.has(p.userId),
        isMe: p.userId === me,
      };
    });
  });

  ngAfterViewInit(): void {
    // Move focus to the result so screen-reader and keyboard users land on it.
    this.heading()?.nativeElement.focus({ preventScroll: true });
  }
}
