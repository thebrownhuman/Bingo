import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { Location, NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { ThemeService } from '../../core/theme.service';
import { AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { SpinnerComponent } from '../../ui/spinner.component';
import { I18nService } from '../../i18n/i18n.service';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { MessageKey } from '../../i18n/messages';
import { TPipe, TnPipe, TrPipe } from '../../i18n/t.pipe';
import { translate, translatePlural } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { LeaderboardPeriod, LeaderboardRow, LeaderboardService, SeasonList, istMonthKey } from './leaderboard.service';
import { seasonMonthName } from './season-label';

/** The tabs: the monthly season first (the default), then the rolling periods. */
export type LeaderboardView = 'season' | LeaderboardPeriod;

/** What every tab's answer has in common. */
interface Board {
  rows: LeaderboardRow[];
  me: LeaderboardRow | null;
}

/** Games a player needs to be ranked in a season until the server says (it sends the number with every season board). */
const DEFAULT_MIN_GAMES = 3;

export const PERIODS: readonly { id: LeaderboardView; label: string; labelKey: MessageKey }[] = [
  { id: 'season', label: 'This season', labelKey: 'lb.season' },
  { id: 'all', label: 'All time', labelKey: 'lb.all' },
  { id: 'month', label: 'This month', labelKey: 'lb.month' },
  { id: 'week', label: 'This week', labelKey: 'lb.week' },
];

const MEDAL_KEYS: MessageKey[] = ['lb.gold', 'lb.silver', 'lb.bronze'];

/** "58%", or a dash for no games. */
export function percent(rate: number): string {
  return Number.isFinite(rate) ? `${Math.round(rate * 100)}%` : '–';
}

/** "12 games · 58% won · 3 in a row" */
export function rowDetail(row: LeaderboardRow, lang: Lang = 'en'): string {
  const parts = [translatePlural(lang, 'lb.games', row.games), translate(lang, 'lb.won', { pct: percent(row.winRate) })];
  if (row.streak > 1) parts.push(translate(lang, 'lb.streak', { n: row.streak }));
  return parts.join(' · ');
}

/**
 * Friends leaderboard: every account ranked by wins, then win rate, then
 * games played, for this month's season (the default, with a picker for past
 * seasons, read-only), all time, the last 30 days or the last 7. Your own row
 * is highlighted, and shown under the list when it is past the rows sent.
 * Loaded lazily from the lobby and the finished room's menu.
 */
@Component({
  selector: 'app-leaderboard',
  imports: [TPipe, TnPipe, TrPipe, LangSwitchComponent, NgTemplateOutlet, RouterLink, AvatarComponent, IconComponent, SpinnerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar topbar--back">
      <button type="button" class="icon-btn icon-btn--plain js-back" [attr.aria-label]="'common.back' | t" (click)="back()">
        <svg icon="back" />
      </button>
      <div class="brand"><svg icon="trophy" />{{ 'lb.title' | t }}</div>
      <span class="spacer"></span>
      <app-lang-switch />
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.theme' | t"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>

    <main class="main lb">
      <div class="lb__hello">
        <p class="eyebrow">{{ 'lb.friends' | t }}</p>
        <h1 class="h1">{{ 'lb.who' | t }}</h1>
      </div>

      <div class="seg" role="tablist" [attr.aria-label]="'lb.period' | t" (keydown)="onTabKey($event)">
        @for (p of periods; track p.id) {
          <button type="button" role="tab" class="js-tab" [id]="'lb-tab-' + p.id" aria-controls="lb-panel"
                  [attr.aria-selected]="period() === p.id" [attr.tabindex]="period() === p.id ? 0 : -1"
                  (click)="select(p.id)">{{ p.labelKey | t }}</button>
        }
      </div>

      @if (period() === 'season') {
        <div class="lb__pick">
          <label class="lb__pl" for="lb-season">{{ 'lb.seasonPick' | t }}</label>
          <select id="lb-season" class="js-season" (change)="pickSeason($any($event.target).value)">
            <option value="" [selected]="pick() === ''">{{ currentOptionLabel() }}</option>
            @for (s of seasonList()?.seasons ?? []; track s.key) {
              <option [value]="s.key" [selected]="pick() === s.key">{{ monthName(s.key) }}</option>
            }
          </select>
        </div>
        <p class="lb__note js-season-note">{{ seasonNote() }}</p>
      }

      <section class="card lb__card" id="lb-panel" role="tabpanel" [attr.aria-labelledby]="'lb-tab-' + period()"
               [attr.aria-busy]="loading()">
        @if (error(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
          <button type="button" class="btn btn--block js-retry" (click)="load(period())"><svg icon="refresh" />{{ 'common.retry' | t }}</button>
        } @else if (!board()) {
          <div class="center lb__wait"><app-spinner [label]="'lb.loading' | t" /></div>
        } @else if (board()!.rows.length === 0) {
          <div class="empty js-empty">
            <div class="empty__art" aria-hidden="true"><span></span><span></span><span></span></div>
            <h2 class="h3">{{ 'lb.empty' | t }}</h2>
            <p class="muted sm">{{ emptyHint() }}</p>
          </div>
        } @else {
          <ol class="lb__list">
            @for (r of board()!.rows; track $index) {
              <ng-container *ngTemplateOutlet="row; context: { $implicit: r, i: $index }" />
            }
          </ol>
          @if (meBelow(); as me) {
            <p class="eyebrow lb__gap">{{ 'lb.yourPlace' | t }}</p>
            <ol class="lb__list">
              <ng-container *ngTemplateOutlet="row; context: { $implicit: me, i: me.rank - 1 }" />
            </ol>
          }
        }
      </section>
    </main>

    <ng-template #row let-r let-i="i">
      <li class="lb__row js-row" [class.lb__row--you]="r.you" [class.lb__row--medal]="r.rank >= 1 && r.rank <= 3" [class.lb__row--unranked]="r.rank === 0"
          [attr.aria-current]="r.you ? 'true' : null">
        <span class="lb__rank lb__rank--{{ r.rank >= 1 && r.rank <= 3 ? r.rank : 'n' }}" aria-hidden="true">{{ r.rank || '–' }}</span>
        <span class="vh">{{ rankLabel(r) }}</span>
        @if (r.userId) {
          <a class="lb__who js-profile-link" [routerLink]="['/profile', r.userId]" [attr.aria-label]="'lb.profileOf' | t: { name: r.displayName }">
            <app-avatar [name]="r.displayName" [seat]="i" [avatar]="r.avatar" />
            <span class="lb__t">
              <span class="lb__n">{{ r.displayName }}@if (r.you) {<span class="chip chip--you"> {{ 'common.you' | t }}</span>}</span>
              <span class="lb__s">{{ detail(r) }}</span>
            </span>
          </a>
        } @else {
          <app-avatar [name]="r.displayName" [seat]="i" />
          <span class="lb__t">
            <span class="lb__n">{{ r.displayName }}@if (r.you) {<span class="chip chip--you"> {{ 'common.you' | t }}</span>}</span>
            <span class="lb__s">{{ detail(r) }}</span>
          </span>
        }
        <span class="lb__w"><b class="num">{{ r.wins }}</b><small> {{ 'lb.wins' | tn: r.wins }}</small></span>
      </li>
    </ng-template>
  `,
  styles: `
    :host{display:contents}
    .lb{max-width:640px;width:100%;margin:0 auto}
    .lb__hello{display:flex;flex-direction:column;gap:4px;padding:4px 2px 0}
    .brand .ic{color:var(--red-text)}
    .lb__pick{display:flex;flex-direction:column;gap:4px;min-height:68px}
    .lb__pl{font-size:var(--fs-sm);font-weight:600;color:var(--ink-2)}
    .lb__pick select{width:100%;height:44px;padding:0 var(--s-3);border:var(--bw-line) solid var(--line);border-radius:var(--r-md);background:var(--paper);color:var(--ink)}
    .lb__note{margin:0;min-height:3.9em;font-size:var(--fs-sm);line-height:1.3;color:var(--ink-2)}
    @media (min-width:480px){.lb__note{min-height:2.7em}}
    .lb__row--unranked .lb__rank{color:var(--ink-3, var(--ink-2));opacity:.7}
    .lb__card{gap:0;padding:var(--s-2) var(--s-4)}
    .lb__wait{min-height:160px}
    .lb__list{display:flex;flex-direction:column}
    .lb__gap{padding:var(--s-3) 0 0;border-top:var(--bw-edge) dotted var(--line);margin-top:var(--s-1)}
    .lb__row{display:flex;align-items:center;gap:var(--s-3);min-height:64px;padding:8px 0;border-bottom:var(--bw-line) dashed var(--line)}
    .lb__row:last-child{border-bottom:0}
    .lb__row--you{margin:0 calc(-1 * var(--s-2));padding:8px var(--s-2);border-radius:var(--r-md);background:var(--inset);
      box-shadow:inset 0 0 0 var(--bw-edge) var(--edge)}
    .lb__rank{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font:700 15px/1 var(--font-display);color:var(--ink-2)}
    .lb__rank--1,.lb__rank--2,.lb__rank--3{border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1);color:#27211A}
    .lb__rank--1{background:var(--mus)}
    .lb__rank--2{background:#C9CDD3}
    .lb__rank--3{background:#D08A4E}
    .lb__who{flex:1;min-width:0;display:flex;align-items:center;gap:var(--s-3);color:inherit;text-decoration:none;border-radius:var(--r-md)}
    .lb__who:hover .lb__n{text-decoration:underline;text-underline-offset:3px}
    .lb__t{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
    .lb__n{display:flex;align-items:center;gap:6px;font-weight:700;line-height:1.2;overflow-wrap:anywhere}
    .lb__row--medal .lb__n{font-size:var(--fs-lg)}
    .lb__s{font-size:var(--fs-sm);color:var(--ink-2);line-height:1.3}
    .lb__w{flex:none;display:flex;flex-direction:column;align-items:flex-end;line-height:1}
    .lb__w b{font:700 26px/1 var(--font-display)}
    .lb__w small{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
  `,
})
export class LeaderboardComponent implements OnInit {
  readonly theme = inject(ThemeService);
  private readonly service = inject(LeaderboardService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly i18n = inject(I18nService);

  readonly periods = PERIODS;
  readonly period = signal<LeaderboardView>('season');
  /** The season picked in the season view: a `YYYY-MM` key, or '' for the running one. */
  readonly pick = signal('');
  /** Past seasons the picker offers; null until the server answers (the running season is always an option). */
  readonly seasonList = signal<SeasonList | null>(null);
  /** Boards fetched on this visit, by tab (and season): switching back shows one at once while it refreshes. */
  private readonly boards = signal<Record<string, Board>>({});
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  /** Guards against a slow answer for a tab the player already left. */
  private requestSeq = 0;

  readonly board = computed(() => this.boards()[this.boardKey(this.period(), this.pick())] ?? null);
  /** The running season's key: the server's word once it has spoken, the IST month meanwhile. */
  readonly currentSeason = computed(() => this.seasonList()?.current ?? istMonthKey(Date.now()));
  readonly currentOptionLabel = computed(() => this.i18n.t('lb.seasonNow', { month: this.monthName(this.currentSeason()) }));
  readonly seasonNote = computed(() => {
    const n = this.seasonList()?.minGames ?? DEFAULT_MIN_GAMES;
    return this.pick() === ''
      ? this.i18n.t('lb.seasonRules', { n })
      : this.i18n.t('lb.seasonFinal', { month: this.monthName(this.pick()), n });
  });
  /** Your row, when the server sent it but it is past the rows in the list. */
  readonly meBelow = computed(() => {
    const b = this.board();
    return b?.me && !b.rows.some((r) => r.you) ? b.me : null;
  });
  readonly emptyHint = computed(() => {
    const view = this.period();
    if (view === 'season') return this.i18n.t(this.pick() === '' ? 'lb.emptySeason' : 'lb.emptyPast');
    return view === 'all' ? this.i18n.t('lb.emptyAll') : this.i18n.t('lb.emptyDays', { n: view === 'week' ? 7 : 30 });
  });

  detail(row: LeaderboardRow): string {
    return rowDetail(row, this.i18n.lang());
  }

  ngOnInit(): void {
    void this.load(this.period());
    void this.loadSeasons();
  }

  /** "November 2026" / "नवंबर 2026", from Intl in the chosen language. */
  monthName(key: string): string {
    return seasonMonthName(key, this.i18n.lang());
  }

  private boardKey(view: LeaderboardView, pick: string): string {
    return view === 'season' ? `season:${pick}` : view;
  }

  rankLabel(r: LeaderboardRow): string {
    if (r.rank === 0) return this.i18n.t('lb.unranked');
    return r.rank <= 3
      ? this.i18n.t('lb.medalRank', { medal: this.i18n.t(MEDAL_KEYS[r.rank - 1]), n: r.rank })
      : this.i18n.t('lb.rank', { n: r.rank });
  }

  select(period: LeaderboardView): void {
    if (period === this.period()) return;
    this.period.set(period);
    void this.load(period);
  }

  /** The season picker: '' is the running season. Past seasons are final, so this only reads. */
  pickSeason(key: string): void {
    if (key === this.pick()) return;
    this.pick.set(key);
    void this.load('season');
  }

  /** The seasons the picker offers. A failure leaves just the running season, which still works. */
  async loadSeasons(): Promise<void> {
    try {
      this.seasonList.set(await this.service.seasons());
    } catch {
      // The picker keeps its one option.
    }
  }

  /** Arrow keys, Home and End move between the period tabs (WAI-ARIA tabs pattern). */
  onTabKey(event: KeyboardEvent): void {
    const i = PERIODS.findIndex((p) => p.id === this.period());
    const last = PERIODS.length - 1;
    const next =
      event.key === 'ArrowRight' ? (i === last ? 0 : i + 1)
      : event.key === 'ArrowLeft' ? (i === 0 ? last : i - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    this.select(PERIODS[next].id);
    const tab = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(`#lb-tab-${PERIODS[next].id}`);
    tab?.focus();
  }

  async load(period: LeaderboardView): Promise<void> {
    const seq = ++this.requestSeq;
    const pick = this.pick();
    this.loading.set(true);
    this.error.set(null);
    try {
      const board = period === 'season' ? await this.service.season(pick || null, this.currentSeason()) : await this.service.get(period);
      if (seq !== this.requestSeq) return;
      this.boards.update((all) => ({ ...all, [this.boardKey(period, pick)]: board }));
    } catch {
      if (seq !== this.requestSeq) return;
      this.error.set('Could not load the leaderboard. Check your connection and try again.');
    } finally {
      if (seq === this.requestSeq) this.loading.set(false);
    }
  }

  /** Back where you came from (the lobby or a finished room), or the lobby when opened directly. */
  back(): void {
    if (this.router.lastSuccessfulNavigation()?.previousNavigation) this.location.back();
    else void this.router.navigate(['/lobby']);
  }
}
