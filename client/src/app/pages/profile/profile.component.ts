import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { BotLevel } from '../../core/models';
import { BOT_LEVELS } from '../../components/shared/bots';
import { seasonBadgeOf, seasonMonthName } from '../leaderboard/season-label';
import { Profile, ProfileBadge, ProfileRecentGame, ProfileService } from '../../core/profile.service';
import { SocketService } from '../../core/socket.service';
import { ThemeService } from '../../core/theme.service';
import { AvatarEditorComponent } from '../../components/avatar-picker/avatar-editor.component';
import { ProfileDialogComponent, ProfileResult } from '../lobby/profile-dialog.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { SpinnerComponent } from '../../ui/spinner.component';
import { SignInMethodsComponent } from './sign-in-methods.component';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { I18nService } from '../../i18n/i18n.service';
import { hasMessage, localeOf, translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { TPipe, TrPipe } from '../../i18n/t.pipe';
import { goalOf, patternNameKey } from '../../core/patterns';

const BOT_ORDER: BotLevel[] = ['easy', 'normal', 'hard', 'lethal'];

/** "Mar 2026", or null. */
export function monthYear(ms: number | null, lang: Lang = 'en'): string | null {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toLocaleDateString(localeOf(lang), { month: 'short', year: 'numeric' });
}

/** "Today", "Yesterday", "3 days ago", else a short date. */
export function whenPlayed(iso: string, now = Date.now(), lang: Lang = 'en'): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const day = (ms: number) => Math.floor(ms / 86_400_000);
  const offset = new Date().getTimezoneOffset() * 60_000;
  const diff = day(now - offset) - day(t - offset);
  if (diff <= 0) return translate(lang, 'pf.today');
  if (diff === 1) return translate(lang, 'pf.yesterday');
  if (diff < 7) return translate(lang, 'pf.daysAgo', { n: diff });
  return new Date(t).toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'short' });
}

/** One line for a recent game: "Won in 18 calls", "Shared the win", "3 of 5 lines" ("3 of 6 lines" on 6x6). */
export function gameResult(g: ProfileRecentGame, lang: Lang = 'en'): string {
  if (g.quit) return translate(lang, 'pf.leftEarly');
  if (g.won && g.coWin) return g.calls ? translate(lang, 'pf.sharedCalls', { n: g.calls }) : translate(lang, 'pf.shared');
  if (g.won) return g.calls ? translate(lang, 'pf.wonCalls', { n: g.calls }) : translate(lang, 'pf.wonWord');
  if (g.lines !== null && g.pattern) return translate(lang, 'pat.cellsOf', { n: g.lines, max: goalOf(g.boardSize === 6 ? 6 : 5, g.pattern) });
  if (g.lines !== null) return translate(lang, 'pf.linesOf', { n: g.lines, max: g.boardSize === 6 ? 6 : 5 });
  return translate(lang, 'pf.lostWord');
}

export function percent(rate: number): string {
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
}

/**
 * A player's profile (`/profile/:userId`, `me` for your own): avatar, stats,
 * badges (locked ones say how to earn them), recent games, and how you do
 * against them. Signed-in accounts only (the route guard and the server
 * both say so). Your own adds the avatar editor and account settings.
 */
@Component({
  selector: 'app-profile',
  imports: [TPipe, TrPipe, LangSwitchComponent, RouterLink, AvatarComponent, IconComponent, SpinnerComponent, SignInMethodsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  template: `
    <header class="topbar topbar--back">
      <button type="button" class="icon-btn icon-btn--plain js-back" [attr.aria-label]="'common.back' | t" (click)="back()">
        <svg icon="back" />
      </button>
      <div class="brand">{{ 'lobby.profile' | t }}</div>
      <span class="spacer"></span>
      <app-lang-switch />
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.theme' | t"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>

    <main class="main pf">
      @if (profile(); as p) {
        <section class="card pf__hero" aria-labelledby="pf-name">
          <div class="pf__who">
            @if (p.you) {
              <button type="button" class="pf__av js-edit-avatar" [attr.aria-label]="'pf.changeYourAvatar' | t" aria-haspopup="dialog" (click)="editAvatar()">
                <app-avatar size="lg" [name]="p.displayName" [avatar]="p.avatar" />
                <span class="pf__pen" aria-hidden="true">{{ 'pf.edit' | t }}</span>
              </button>
            } @else {
              <app-avatar size="lg" [name]="p.displayName" [avatar]="p.avatar" />
            }
            <div class="pf__id">
              <p class="eyebrow">{{ (p.you ? 'common.you' : 'pdlg.player') | t }}</p>
              <h1 class="h2 pf__name js-profile-name" id="pf-name">{{ p.displayName }}</h1>
              @if (since(); as s) {<p class="sm muted">{{ 'pf.since' | t: { date: s } }}</p>}
            </div>
          </div>
          @if (p.versus; as v) {
            <div class="pf__vs js-versus" [class.pf__vs--you]="v.wins > v.losses" [class.pf__vs--them]="v.losses > v.wins">
              <span class="pf__vs-side">
                <span class="pf__vs-k">{{ 'common.you' | t }}</span>
                <b class="num pf__vs-n">{{ v.wins }}</b>
              </span>
              <span class="pf__vs-mid" aria-hidden="true">–</span>
              <span class="pf__vs-side pf__vs-side--r">
                <b class="num pf__vs-n">{{ v.losses }}</b>
                <span class="pf__vs-k">{{ p.displayName }}</span>
              </span>
              <p class="pf__vs-cap">{{ versusLine() }}</p>
              @if (seriesLine(); as s) {
                <p class="pf__vs-cap pf__vs-series js-series-versus"><span aria-hidden="true">🏆 </span>{{ s }}</p>
              }
            </div>
          }
          @if (p.you) {
            <div class="row pf__acts">
              <button type="button" class="btn btn--ghost btn--sm js-edit-avatar-btn" aria-haspopup="dialog" (click)="editAvatar()">{{ 'pf.changeAvatar' | t }}</button>
              <button type="button" class="btn btn--ghost btn--sm js-account" aria-haspopup="dialog" (click)="account()"><svg icon="key" />{{ 'pf.account' | t }}</button>
            </div>
          }
        </section>

        <section class="pf__stats" [attr.aria-label]="'pf.stats' | t">
          <div class="pf__tile pf__tile--a"><b class="num">{{ p.stats.games }}</b><span>{{ 'pf.games' | t }}</span></div>
          <div class="pf__tile pf__tile--b"><b class="num">{{ p.stats.wins }}</b><span>{{ 'pf.wins' | t }}</span></div>
          <div class="pf__tile pf__tile--c"><b class="num">{{ winRate() }}</b><span>{{ 'stats.winRate' | t }}</span></div>
          <div class="pf__tile"><b class="num">{{ p.stats.coWins }}</b><span>{{ 'pf.coWins' | t }}</span></div>
          <div class="pf__tile"><b class="num">{{ p.stats.currentStreak }}</b><span>{{ 'pf.streakNow' | t }}</span></div>
          <div class="pf__tile"><b class="num">{{ p.stats.bestStreak }}</b><span>{{ 'pf.bestStreak' | t }}</span></div>
          <div class="pf__tile pf__tile--fast js-fastest-5">
            <b class="num">{{ p.stats.fastestWin ?? '—' }}</b>
            <span>{{ (p.stats.fastestWin ? 'pf.fast5' : 'pf.fast5None') | t }}</span>
          </div>
          <div class="pf__tile pf__tile--fast js-fastest-6">
            <b class="num">{{ p.stats.fastestWin6 ?? '—' }}</b>
            <span>{{ (p.stats.fastestWin6 ? 'pf.fast6' : 'pf.fast6None') | t }}</span>
          </div>
        </section>

        <section class="card pf__card" aria-labelledby="pf-badges">
          <div class="pf__head">
            <h2 class="card__title" id="pf-badges">{{ 'pf.badges' | t }}</h2>
            <span class="chip js-badge-count">{{ 'pf.badgeCount' | t: { n: earnedCount(), max: p.badges.length } }}</span>
          </div>
          <ul class="pf__badges">
            @for (b of p.badges; track b.id) {
              <li class="pf__badge js-badge" [class.is-locked]="b.earnedAt === null" [attr.data-badge]="b.id">
                <span class="pf__bi" aria-hidden="true">{{ b.earnedAt === null ? '🔒' : b.icon }}</span>
                <span class="pf__bn">{{ badgeName(b) }}</span>
                <span class="pf__bh">{{ badgeLine(b) }}</span>
              </li>
            }
          </ul>
        </section>

        @if (botRows().length) {
          <section class="card pf__card" aria-labelledby="pf-bots">
            <h2 class="card__title" id="pf-bots">{{ 'pf.againstBots' | t }}</h2>
            <p class="sm muted">{{ 'pf.botsSub' | t }}</p>
            <ul class="pf__bots">
              @for (b of botRows(); track b.level) {
                <li class="pf__bot"><span>{{ b.labelKey | t }}</span><b class="num">{{ b.wins }}–{{ b.games - b.wins }}</b></li>
              }
            </ul>
          </section>
        }

        @if (p.rivals.length) {
          <section class="card pf__card" aria-labelledby="pf-rivals">
            <h2 class="card__title" id="pf-rivals">{{ (p.you ? 'pf.yourRivals' : 'pf.rivals') | t }}</h2>
            <ul class="pf__rivals">
              @for (r of p.rivals; track r.userId; let i = $index) {
                <li>
                  <a class="pf__rival js-rival" [routerLink]="['/profile', r.userId]">
                    <app-avatar size="sm" [name]="r.displayName" [seat]="i" [avatar]="r.avatar" />
                    <span class="pf__rn">{{ r.displayName }}</span>
                    <span class="pf__rs num" [class.is-ahead]="r.wins > r.losses" [class.is-behind]="r.losses > r.wins">
                      {{ r.wins }}–{{ r.losses }}
                    </span>
                  </a>
                </li>
              }
            </ul>
          </section>
        }

        <section class="card pf__card" aria-labelledby="pf-recent">
          <h2 class="card__title" id="pf-recent">{{ 'pf.recent' | t }}</h2>
          @if (p.recent.length) {
            <ul class="pf__games">
              @for (g of p.recent; track $index) {
                <li class="pf__game" [class.is-won]="g.won">
                  <span class="pf__gm" aria-hidden="true">{{ g.won ? (g.coWin ? '🤝' : '🏆') : g.quit ? '🚪' : '🎲' }}</span>
                  <span class="pf__gt">
                    <b>{{ result(g) }}</b>
                    <small>{{ g.opponents.length ? ('pf.vs' | t: { names: g.opponents.join(', ') }) : ('pf.solo' | t) }}@if (g.blind) {<span class="js-game-blind"> · {{ 'gn.blind' | t }}</span>}@if (g.pattern) {<span class="js-game-pattern"> · {{ patternKey(g.pattern) | t }}</span>}</small>
                  </span>
                  <span class="pf__gd sm muted">{{ when(g.playedAt) }}</span>
                </li>
              }
            </ul>
          } @else {
            <p class="sm muted">{{ 'pf.noGames' | t }}</p>
          }
        </section>

        @if (p.you) {
          <app-sign-in-methods />
        }
      } @else if (error(); as e) {
        <section class="card pf__card">
          <p class="notice notice--error js-profile-error" role="alert"><svg icon="alert" /><span>{{ e | tr }}</span></p>
          <button type="button" class="btn btn--ghost" (click)="back()">{{ 'common.back' | t }}</button>
        </section>
      } @else {
        <section class="card pf__card pf__wait"><app-spinner [label]="'pf.loading' | t" /></section>
      }
    </main>
  `,
  styles: `
    .pf{max-width:640px;width:100%;margin:0 auto;gap:var(--s-4)}
    .pf>*{flex-shrink:0}
    .pf__hero{gap:var(--s-4);overflow:hidden;position:relative}
    .pf__hero::before{content:"";position:absolute;inset:0 0 auto 0;height:64px;pointer-events:none;
      background:repeating-linear-gradient(-45deg,var(--inset) 0 10px,transparent 10px 20px);opacity:.9}
    .pf__who{position:relative;display:flex;align-items:center;gap:var(--s-4);padding-top:var(--s-2)}
    .pf__av{position:relative;flex:none;border:0;padding:0;background:none;border-radius:50%;cursor:pointer}
    .pf__av:focus-visible{outline:3px solid var(--edge);outline-offset:3px}
    .pf__pen{position:absolute;right:-6px;bottom:-4px;padding:2px 8px;border-radius:999px;font-size:var(--fs-xs);font-weight:700;
      background:var(--mus);color:var(--on-mus);border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1)}
    .pf__id{min-width:0;display:flex;flex-direction:column;gap:2px}
    .pf__name{overflow-wrap:anywhere;line-height:1.1}
    .pf__vs{position:relative;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:var(--s-2);
      padding:var(--s-3);border-radius:var(--r-md);background:var(--inset);border:var(--bw-edge) solid var(--edge)}
    .pf__vs-side{display:flex;align-items:center;gap:var(--s-2);min-width:0}
    .pf__vs-side--r{justify-content:flex-end;text-align:right}
    .pf__vs-k{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
    .pf__vs-n{font:700 34px/1 var(--font-display);padding:2px 10px;border-radius:12px}
    .pf__vs-mid{font:700 24px/1 var(--font-display);color:var(--ink-2)}
    .pf__vs--you .pf__vs-side:first-child .pf__vs-n,.pf__vs--them .pf__vs-side--r .pf__vs-n{
      background:var(--mus);color:var(--on-mus);border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1)}
    .pf__vs-cap{grid-column:1 / -1;text-align:center;font-size:var(--fs-sm);color:var(--ink-2)}
    .pf__vs-series{margin-top:-4px;font-weight:700;color:var(--ink)}
    .pf__acts{flex-wrap:wrap;gap:var(--s-2)}
    .pf__stats{display:grid;grid-template-columns:repeat(6,1fr);gap:var(--s-2)}
    .pf__stats>.pf__tile{grid-column:span 2}
    .pf__tile{display:flex;flex-direction:column;justify-content:center;gap:2px;min-height:76px;padding:var(--s-3);
      border-radius:var(--r-md);background:var(--paper);border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1)}
    .pf__tile b{font:700 26px/1 var(--font-display)}
    .pf__tile span{font-size:var(--fs-xs);color:var(--ink-2);font-weight:600;line-height:1.2}
    .pf__tile--a{background:var(--mus);color:var(--on-mus)}
    .pf__tile--a span{color:inherit;opacity:.8}
    .pf__tile--b{background:var(--green);color:var(--on-green)}
    .pf__tile--b span{color:inherit;opacity:.85}
    .pf__tile--c{background:var(--red);color:var(--on-red)}
    .pf__tile--c span{color:inherit;opacity:.85}
    /* The two fastest wins (5x5, 6x6) share the last row: half each. */
    .pf__stats>.pf__tile--fast{grid-column:span 3;flex-direction:row;align-items:center;gap:var(--s-3);min-height:60px}
    .pf__card{gap:var(--s-3)}
    .pf__head{display:flex;align-items:center;justify-content:space-between;gap:var(--s-2)}
    .pf__badges{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:var(--s-2)}
    .pf__badge{display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px;padding:var(--s-3) var(--s-2);
      border-radius:var(--r-md);background:var(--inset);border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1)}
    .pf__bi{font-size:30px;line-height:1.1;font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif}
    .pf__bn{font-weight:700;font-size:var(--fs-sm);line-height:1.2}
    .pf__bh{font-size:var(--fs-xs);color:var(--ink-2);line-height:1.3}
    .pf__badge.is-locked{background:transparent;border-style:dashed;border-color:var(--line);box-shadow:none}
    .pf__badge.is-locked .pf__bi{filter:grayscale(1);opacity:.55;font-size:22px}
    .pf__bots{display:grid;grid-template-columns:repeat(2,1fr);gap:var(--s-2)}
    .pf__bot{display:flex;justify-content:space-between;align-items:center;padding:var(--s-2) var(--s-3);border-radius:var(--r-md);
      background:var(--inset);font-weight:600}
    .pf__rivals,.pf__games{display:flex;flex-direction:column}
    .pf__rival{display:flex;align-items:center;gap:var(--s-3);min-height:52px;padding:4px 0;color:inherit;text-decoration:none;
      border-bottom:var(--bw-line) dashed var(--line)}
    li:last-child > .pf__rival{border-bottom:0}
    .pf__rival:hover .pf__rn{text-decoration:underline;text-underline-offset:3px}
    .pf__rn{flex:1;min-width:0;font-weight:700;overflow-wrap:anywhere}
    .pf__rs{font:700 18px/1 var(--font-display);padding:4px 10px;border-radius:999px;background:var(--inset)}
    .pf__rs.is-ahead{background:var(--green);color:var(--on-green)}
    .pf__rs.is-behind{background:var(--red);color:var(--on-red)}
    .pf__game{display:flex;align-items:center;gap:var(--s-3);min-height:52px;padding:6px 0;border-bottom:var(--bw-line) dashed var(--line)}
    .pf__game:last-child{border-bottom:0}
    .pf__gm{flex:none;width:36px;height:36px;display:grid;place-items:center;border-radius:50%;background:var(--inset);font-size:18px}
    .pf__game.is-won .pf__gm{background:var(--mus)}
    .pf__gt{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;line-height:1.25}
    .pf__gt small{color:var(--ink-2);font-size:var(--fs-xs);overflow-wrap:anywhere}
    .pf__gd{flex:none;text-align:right}
    .pf__wait{min-height:200px;display:grid;place-items:center}
    @media (min-width:600px){
      .pf__stats{grid-template-columns:repeat(4,1fr)}
      .pf__stats>.pf__tile,.pf__stats>.pf__tile--fast{grid-column:span 1}
      .pf__stats>.pf__tile--fast{flex-direction:column;align-items:flex-start;gap:2px;min-height:76px}
      .pf__bots{grid-template-columns:repeat(4,1fr)}
    }
    @media (max-width:360px){
      .pf__stats{grid-template-columns:repeat(2,1fr)}
      .pf__stats>.pf__tile,.pf__stats>.pf__tile--fast{grid-column:span 1}
      .pf__stats>.pf__tile--fast{flex-direction:column;align-items:flex-start;gap:2px;min-height:76px}
      .pf__tile b{font-size:22px}
      .pf__badges{grid-template-columns:repeat(2,1fr)}
      .pf__vs-n{font-size:28px;padding:2px 8px}
    }
  `,
})
export class ProfileComponent {
  readonly theme = inject(ThemeService);
  private readonly profiles = inject(ProfileService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly dialogs = inject(AppDialog);
  private readonly auth = inject(AuthService);
  private readonly socket = inject(SocketService);
  private readonly i18n = inject(I18nService);

  readonly profile = signal<Profile | null>(null);
  readonly error = signal<string | null>(null);

  readonly since = computed(() => monthYear(this.profile()?.memberSince ?? null, this.i18n.lang()));
  readonly winRate = computed(() => percent(this.profile()?.stats.winRate ?? 0));
  readonly earnedCount = computed(() => this.profile()?.badges.filter((b) => b.earnedAt !== null).length ?? 0);
  readonly botRows = computed(() => {
    const bots = this.profile()?.stats.bots;
    if (!bots) return [];
    return BOT_ORDER.filter((l) => (bots[l]?.games ?? 0) > 0).map((level) => ({
      level,
      labelKey: BOT_LEVELS.find((c) => c.level === level)!.labelKey,
      games: bots[level].games,
      wins: bots[level].wins,
    }));
  });
  /** "Series: you lead 2–1", or null before the first series together. */
  readonly seriesLine = computed(() => {
    const p = this.profile();
    const s = p?.seriesVersus;
    if (!p || !s || s.series < 1) return null;
    const score = `${Math.max(s.wins, s.losses)}–${Math.min(s.wins, s.losses)}`;
    if (s.wins > s.losses) return this.i18n.t('pf.seriesYou', { score });
    if (s.losses > s.wins) return this.i18n.t('pf.seriesThem', { name: p.displayName, score });
    return this.i18n.t('pf.seriesTie', { score });
  });
  readonly versusLine = computed(() => {
    const p = this.profile();
    const v = p?.versus;
    if (!p || !v) return '';
    const games = this.i18n.tn('pf.together', v.games);
    if (v.wins > v.losses) return this.i18n.t('pf.youLead', { games });
    if (v.losses > v.wins) return this.i18n.t('pf.theyLead', { name: p.displayName, games });
    return this.i18n.t('pf.square', { games });
  });

  constructor() {
    // Rival links go profile to profile: the same component, a new id.
    const sub = inject(ActivatedRoute).paramMap.subscribe((params) => void this.load(params.get('userId') || 'me'));
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  private async load(id: string): Promise<void> {
    this.profile.set(null);
    this.error.set(null);
    try {
      this.profile.set(await this.profiles.get(id));
    } catch (err) {
      const status = (err as { status?: number })?.status;
      this.error.set(
        status === 404
          ? 'That player isn’t here any more.'
          : status === 0
            ? 'Can’t reach the server. Check your connection.'
            : 'Could not load this profile.',
      );
    }
  }

  protected readonly patternKey = patternNameKey;

  protected result(g: ProfileRecentGame): string {
    return gameResult(g, this.i18n.lang());
  }

  protected when(iso: string): string {
    return whenPlayed(iso, Date.now(), this.i18n.lang());
  }

  /** The server names badges in English; Hindi has its own by id (an unknown id keeps the server's text). */
  protected badgeName(b: ProfileBadge): string {
    // A season badge names its month, in the chosen language, by Intl.
    const season = seasonBadgeOf(b.id);
    if (season) return this.i18n.t(`badge.season-${season.place}.name`, { month: seasonMonthName(season.key, this.i18n.lang(), 'short') });
    const key = `badge.${b.id}.name`;
    return this.i18n.lang() === 'hi' && hasMessage(key) ? this.i18n.t(key) : b.name;
  }

  protected badgeLine(b: ProfileBadge): string {
    if (b.earnedAt === null) {
      const key = `badge.${b.id}.how`;
      return this.i18n.lang() === 'hi' && hasMessage(key) ? this.i18n.t(key) : b.how;
    }
    const lang = this.i18n.lang();
    return b.earnedAt > 0
      ? this.i18n.t('pf.earnedOn', { date: new Date(b.earnedAt).toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'short' }) })
      : this.i18n.t('pf.earned');
  }

  editAvatar(): void {
    const ref = this.dialogs.open<unknown>(AvatarEditorComponent);
    ref.closed.subscribe((avatar) => {
      const p = this.profile();
      if (avatar !== undefined && p?.you) this.profile.set({ ...p, avatar: this.profiles.myAvatar() ?? null });
    });
  }

  account(): void {
    const ref = this.dialogs.open<ProfileResult>(ProfileDialogComponent);
    ref.closed.subscribe((result) => {
      if (result !== 'signout') return;
      this.profiles.reset();
      this.socket.disconnect();
      this.auth.logout();
      void this.router.navigate(['/login']);
    });
  }

  back(): void {
    if (this.router.lastSuccessfulNavigation()?.previousNavigation) this.location.back();
    else void this.router.navigate(['/lobby']);
  }
}
