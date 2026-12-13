import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, Signal, computed, inject, input } from '@angular/core';
import { PublicSeries, PublicSeriesScore, SeriesSetting } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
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

/** The two rows the chip shows: the leaders (the server sends points first). */
export function seriesLeaders(series: PublicSeries): PublicSeriesScore[] {
  return series.scores.slice(0, 2);
}

/** "Bo5 · Ann 2 – Ben 1": the chip's text, top two only. */
export function seriesChipText(series: PublicSeries): string {
  const top = seriesLeaders(series).map((r) => `${r.displayName} ${r.points}`);
  return [`Bo${series.bestOf}`, top.join(' – ')].filter(Boolean).join(' · ');
}

/** The champions' score against the best of the rest: "3–1", or "2–2" for co-champions alone. */
function finalScore(series: PublicSeries): string {
  const champs = new Set(series.championUserIds);
  const top = series.scores.find((r) => champs.has(r.userId))?.points ?? 0;
  const rest = series.scores.filter((r) => !champs.has(r.userId));
  const next = rest.length ? Math.max(...rest.map((r) => r.points)) : top;
  return `${top}–${next}`;
}

/** "Ann wins the series 3–1", "You win the series 2–0", "Ann and Ben share the series 2–1". Empty while it runs. */
export function seriesWinLine(series: PublicSeries | null | undefined, meId: string | null): string {
  if (!series || !isSeriesOver(series)) return '';
  const champs = series.scores.filter((r) => series.championUserIds.includes(r.userId));
  const names = champs.map((r) => nameOf(r, meId)).sort((a, b) => Number(b === 'You') - Number(a === 'You'));
  const score = finalScore(series);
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
 * The full series table: points first, the champions crowned, people who
 * left greyed out with their score kept. Used by the dialog and the results screen.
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
        @for (r of series().scores; track r.userId) {
          <tr class="js-series-row" [class.is-left]="r.left" [class.is-me]="r.userId === meId()" [class.is-champ]="isChamp(r)">
            <th scope="row">
              <span class="sr-table__n">{{ r.displayName }}</span>
              @if (isChamp(r)) {&ngsp;<span class="chip chip--champ js-champ"><svg icon="crown" />Champion</span>}
              @if (r.userId === meId()) {&ngsp;<span class="chip chip--you">You</span>}
              @if (r.left) {&ngsp;<span class="sr-table__left">left</span>}
            </th>
            <td class="num">{{ r.points }}</td>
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
  `,
})
export class SeriesTableComponent {
  readonly series = input.required<PublicSeries>();
  readonly meId = input<string | null>(null);

  readonly caption = computed(() => `Best of ${this.series().bestOf} series score, first to ${this.series().target} wins`);

  isChamp(r: PublicSeriesScore): boolean {
    return this.series().championUserIds.includes(r.userId);
  }
}

export interface SeriesDialogData {
  series: Signal<PublicSeries | null | undefined>;
  meId: string | null;
}

/** The full table from the chip; live while open. */
@Component({
  selector: 'app-series-dialog',
  imports: [DialogShellComponent, SeriesTableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data.series(); as s) {
      <app-dialog-shell closable icon="crown" [heading]="'Series · best of ' + s.bestOf">
        {{ sub() }}
        <div dialogExtra class="series-dialog">
          @if (s.scores.length) {
            <app-series-table [series]="s" [meId]="data.meId" />
          } @else {
            <p class="muted">No games yet.</p>
          }
        </div>
        <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">Close</button>
      </app-dialog-shell>
    } @else {
      <app-dialog-shell closable heading="Series off">
        The host turned series play off.
        <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">Close</button>
      </app-dialog-shell>
    }
  `,
})
export class SeriesDialogComponent {
  protected readonly data = inject<SeriesDialogData>(DIALOG_DATA);
  protected readonly ref = inject(DialogRef);

  readonly sub = computed(() => {
    const s = this.data.series();
    if (!s) return '';
    const won = seriesWinLine(s, this.data.meId);
    if (won) return `${won}. The next game starts a new series.`;
    const played = s.games === 1 ? '1 game played' : `${s.games} games played`;
    return `First to ${s.target} wins takes the series. ${played}.`;
  });
}

/**
 * Compact series score for the game room ("Bo5 · Ann 2 – Ben 1"). Names
 * shrink before the numbers do, so it fits a 320 px phone. Tap for the full
 * table. The crown shows once the series is won.
 */
@Component({
  selector: 'app-series-chip',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'series-chip-host' },
  template: `
    <button type="button" class="pill series-chip js-series-chip" [class.is-won]="over()" [attr.aria-label]="label()" (click)="open()">
      @if (over()) {<svg icon="crown" />}
      <span class="series-chip__bo">Bo{{ series().bestOf }}</span>
      @for (r of leaders(); track r.userId; let i = $index) {
        &ngsp;<span aria-hidden="true">{{ i === 0 ? '·' : '–' }}</span>&ngsp;<span class="series-chip__n" [class.is-left]="r.left">{{ r.displayName }}</span>&ngsp;<b>{{ r.points }}</b>
      }
    </button>
  `,
  styles: `
    .series-chip-host{display:flex;min-width:0;flex:0 1 auto}
    .series-chip{min-width:0;max-width:100%;gap:4px;padding:0 10px;white-space:nowrap;font-size:var(--fs-xs)}
    .series-chip.is-won{background:var(--mus);color:var(--on-mus)}
    .series-chip__bo{font-weight:800}
    .series-chip__n{min-width:2ch;max-width:7ch;overflow:hidden;text-overflow:ellipsis;font-weight:600}
    .series-chip__n.is-left{opacity:.6}
    .series-chip b{font-variant-numeric:tabular-nums}
    @container app (max-width:359px){.series-chip{padding:0 8px;gap:3px}.series-chip__n{max-width:4ch}}
  `,
})
export class SeriesChipComponent {
  private readonly dialogs = inject(AppDialog);

  readonly series = input.required<PublicSeries>();
  readonly meId = input<string | null>(null);

  readonly over = computed(() => isSeriesOver(this.series()));
  readonly leaders = computed(() => seriesLeaders(this.series()));
  readonly label = computed(() => `${seriesLabel(this.series(), this.meId())} Show the series table.`);

  open(): void {
    const data: SeriesDialogData = { series: this.series, meId: this.meId() };
    this.dialogs.open(SeriesDialogComponent, { data });
  }
}
