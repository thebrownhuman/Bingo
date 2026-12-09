import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { GameRecord, PlayerProfile } from '../../core/player-profile.service';
import { joinNames } from '../../components/shared/names';
import { timeAgo } from '../../components/shared/time';

/** Played / Won / Win rate tiles. */
@Component({
  selector: 'app-game-stats',
  host: { class: 'stats' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stat"><b class="num">{{ profile().gamesPlayed }}</b><span>Played</span></div>
    <div class="stat"><b class="num">{{ profile().gamesWon }}</b><span>Won</span></div>
    <div class="stat"><b class="num">{{ winRate() }}</b><span>Win rate</span></div>
  `,
})
export class GameStatsComponent {
  readonly profile = input.required<PlayerProfile>();
  protected readonly winRate = computed(() => {
    const { gamesPlayed, gamesWon } = this.profile();
    return gamesPlayed ? `${Math.round((gamesWon / gamesPlayed) * 100)}%` : '–';
  });
}

/** Recent games, newest first: result, who else played, and when. */
@Component({
  selector: 'app-game-list',
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="games">
      @for (g of rows(); track $index) {
        <li><span class="r" [class.w]="g.won">{{ g.won ? 'Won' : 'Lost' }}</span>{{ g.with }}<small>{{ g.when }}</small></li>
      }
    </ul>
  `,
})
export class GameListComponent {
  readonly games = input.required<GameRecord[]>();
  /** Show only the newest few (the lobby card); the profile shows them all. */
  readonly limit = input<number | null>(null);
  protected readonly rows = computed(() => {
    const now = Date.now();
    const games = this.limit() === null ? this.games() : this.games().slice(0, this.limit()!);
    return games.map((g) => ({
      won: g.won,
      with: g.opponents.length ? `With ${joinNames(g.opponents)}` : 'Everyone else left',
      when: timeAgo(g.playedAt, now),
    }));
  });
}
