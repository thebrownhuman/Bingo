import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { GameRecord, PlayerProfile } from '../../core/player-profile.service';
import { joinNamesIn } from '../../i18n/translate';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { timeAgo } from '../../components/shared/time';

/** Played / Won / Win rate tiles. */
@Component({
  selector: 'app-game-stats',
  imports: [TPipe],
  host: { class: 'stats' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stat"><b class="num">{{ profile().gamesPlayed }}</b><span>{{ 'stats.played' | t }}</span></div>
    <div class="stat"><b class="num">{{ profile().gamesWon }}</b><span>{{ 'stats.won' | t }}</span></div>
    <div class="stat"><b class="num">{{ winRate() }}</b><span>{{ 'stats.winRate' | t }}</span></div>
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
  imports: [TPipe],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="games">
      @for (g of rows(); track $index) {
        <li><span class="r" [class.w]="g.won">{{ (g.won ? 'stats.won' : 'stats.lost') | t }}</span>{{ g.with }}<small>{{ g.when }}</small></li>
      }
    </ul>
  `,
})
export class GameListComponent {
  private readonly i18n = inject(I18nService);
  readonly games = input.required<GameRecord[]>();
  /** Show only the newest few (the lobby card); the profile shows them all. */
  readonly limit = input<number | null>(null);
  protected readonly rows = computed(() => {
    const now = Date.now();
    const lang = this.i18n.lang();
    const games = this.limit() === null ? this.games() : this.games().slice(0, this.limit()!);
    return games.map((g) => ({
      won: g.won,
      with: g.opponents.length ? this.i18n.t('stats.with', { names: joinNamesIn(lang, g.opponents) }) : this.i18n.t('stats.everyoneLeft'),
      when: timeAgo(g.playedAt, now, lang),
    }));
  });
}
