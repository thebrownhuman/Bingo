import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PublicPlayer, PublicSeries, PublicSeriesScore, SeriesSetting, TeamId } from '../../core/models';
import { teamName } from '../../core/teams';
import { IconComponent } from '../../ui/icon.component';
import { joinNames } from '../shared/names';

/** The host's choice as the setting value: 'off', 'bo3' or 'bo5'. */
export function seriesSettingOf(series: PublicSeries | null | undefined): SeriesSetting {
  if (!series) return 'off';
  return series.bestOf === 3 ? 'bo3' : 'bo5';
}

const SETTING_LABELS: Record<SeriesSetting, string> = { off: 'Off', bo3: 'Best of 3', bo5: 'Best of 5' };

export function seriesSettingLabel(setting: SeriesSetting): string {
  return SETTING_LABELS[setting] ?? setting;
}

export function isSeriesOver(series: PublicSeries | null | undefined): boolean {
  return !!series && series.championUserIds.length > 0;
}

/** Between series: off, nothing counted yet, or won. The host may change the setting only then. */
export function canChangeSeries(series: PublicSeries | null | undefined): boolean {
  return !series || series.games === 0 || isSeriesOver(series);
}

function nameOf(row: PublicSeriesScore, meId: string | null): string {
  return row.userId === meId ? 'You' : row.displayName;
}

/**
 * "Game 2 of 5": which game of the series just ended, with no score (that
 * waits for the end). More than two players can stretch a series past its
 * length: "Game 4 · best of 3".
 */
export function seriesGameLine(series: PublicSeries): string {
  return series.games <= series.bestOf ? `Game ${series.games} of ${series.bestOf}` : `Game ${series.games} · best of ${series.bestOf}`;
}

/** Most games won first; on a tie, players still in the room before those who left. Otherwise as sent. */
export function seriesStandings(series: PublicSeries): PublicSeriesScore[] {
  return [...series.scores].sort((a, b) => b.points - a.points || Number(a.left) - Number(b.left));
}

/** The champions' score against the best of the rest: "3–1", or "2–2" for co-champions alone. */
function finalScore(series: PublicSeries): string {
  const champs = new Set(series.championUserIds);
  const top = series.scores.find((r) => champs.has(r.userId))?.points ?? 0;
  const rest = series.scores.filter((r) => !champs.has(r.userId));
  const next = rest.length ? Math.max(...rest.map((r) => r.points)) : top;
  return `${top}–${next}`;
}

/**
 * "Ann wins the series 3–1", "You win the series 2–0", "Ann and Ben share the series 2–1". Empty while it runs.
 * Teams mode (`players` with teams): champions who are all on one team win it as that team, "Red team wins the series 2–0".
 */
export function seriesWinLine(series: PublicSeries | null | undefined, meId: string | null, players: readonly PublicPlayer[] = []): string {
  if (!series || !isSeriesOver(series)) return '';
  const champs = series.scores.filter((r) => series.championUserIds.includes(r.userId));
  const names = champs.map((r) => nameOf(r, meId)).sort((a, b) => Number(b === 'You') - Number(a === 'You'));
  const score = finalScore(series);
  const teams = new Set(champs.map((r) => players.find((p) => p.userId === r.userId)?.team ?? null));
  const [team] = [...teams];
  if (champs.length > 1 && teams.size === 1 && team) return `${teamName(team)} team wins the series ${score}`;
  if (names.length > 1) return `${joinNames(names).replace(/ & ([^&]*)$/, ' and $1')} share the series ${score}`;
  return `${names[0]} ${names[0] === 'You' ? 'win' : 'wins'} the series ${score}`;
}

/**
 * Screen-reader text for the score: "Best of 3 series, first to 2 wins. Ann 2, Ben 1, Cat 0 (left)."
 * plus the result once the series is won.
 */
export function seriesLabel(series: PublicSeries, meId: string | null): string {
  const rows = series.scores.map((r) => `${nameOf(r, meId)} ${r.points}${r.left ? ' (left)' : ''}`);
  const head = `Best of ${series.bestOf} series, first to ${series.target} wins.`;
  const score = rows.length ? ` ${rows.join(', ')}.` : ' No games yet.';
  const won = seriesWinLine(series, meId);
  return `${head}${score}${won ? ` ${won.replace(/(\d)–(\d)/, '$1 to $2')}.` : ''}`;
}

/**
 * The full series table: most games won first, the champions crowned, people
 * who left greyed out with their wins kept. Shown on the results once the
 * series is won.
 */
@Component({
  selector: 'app-series-table',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <table class="sr-table">
      <caption class="vh">{{ caption() }}</caption>
      <thead class="vh"><tr><th scope="col">Player</th><th scope="col">Wins</th></tr></thead>
      <tbody>
        @for (r of rows(); track r.userId) {
          <tr class="js-series-row" [class.is-left]="r.left" [class.is-me]="r.userId === meId()" [class.is-champ]="isChamp(r)">
            <th scope="row">
              <span class="sr-table__n">{{ r.displayName }}</span>
              @if (isChamp(r)) {&ngsp;<span class="chip chip--champ js-champ"><svg icon="crown" />Champion</span>}
              @if (r.userId === meId()) {&ngsp;<span class="chip chip--you">You</span>}
              @if (teamOf(r); as t) {&ngsp;<span class="chip chip--team js-team-chip" [attr.data-team]="t">{{ teamLabel(t) }}</span>}
              @if (r.left) {&ngsp;<span class="sr-table__left">left</span>}
            </th>
            <td class="num">{{ r.points }}<small class="sr-table__w"> {{ r.points === 1 ? 'win' : 'wins' }}</small></td>
          </tr>
        }
      </tbody>
    </table>
  `,
  styles: `
    .sr-table{width:100%;border-collapse:collapse}
    .sr-table tr{border-bottom:var(--bw-line) dashed var(--line)}
    .sr-table tr:last-child{border-bottom:0}
    .sr-table th{text-align:left;font-weight:700;padding:8px 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
    .sr-table__n{min-width:0;overflow-wrap:anywhere}
    .sr-table td{text-align:right;font:700 20px/1 var(--font-display);padding:8px 0 8px 12px;width:1%;white-space:nowrap}
    .sr-table tr.is-left{color:var(--ink-2);opacity:.65}
    .sr-table__left{font-size:var(--fs-xs);font-weight:500}
    .sr-table__w{font:600 var(--fs-xs)/1 var(--font-body);color:var(--ink-2)}
  `,
})
export class SeriesTableComponent {
  readonly series = input.required<PublicSeries>();
  readonly meId = input<string | null>(null);
  /** The room's players: in teams mode each row wears its team. */
  readonly players = input<readonly PublicPlayer[]>([]);
  protected readonly teamLabel = teamName;

  teamOf(r: PublicSeriesScore): TeamId | null {
    return this.players().find((p) => p.userId === r.userId)?.team ?? null;
  }

  readonly caption = computed(() => `Best of ${this.series().bestOf} series score, first to ${this.series().target} wins`);
  readonly rows = computed(() => seriesStandings(this.series()));

  isChamp(r: PublicSeriesScore): boolean {
    return this.series().championUserIds.includes(r.userId);
  }
}
