import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConfettiService } from '../../core/confetti.service';
import { EffectsSettingsService } from '../../core/effects-settings.service';
import { CallRecord, PublicDaily, PublicPlayer, PublicSeries, RoomSettings, WinPattern } from '../../core/models';
import { DailyResultsComponent } from '../daily/daily-results.component';
import { LINES_TO_WIN, completedLines, isSpeed, presenceOf } from '../../core/game-rules';
import { patternCells, patternNameKey } from '../../core/patterns';
import { ShareCardData, buildShareCardData } from '../../core/share-card';
import { ShareResultButtonComponent } from './share-result-button.component';

const LINE_COUNT_WORDS: Record<number, string> = { 5: 'five', 6: 'six' };
const LINE_COUNT_WORDS_HI: Record<number, string> = { 5: 'पाँच', 6: 'छह' };
import { AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { joinNamesIn, listWithIn, translate, translatePlural } from '../../i18n/translate';
import { botTag } from '../shared/bots';
import { SeriesTableComponent, isSeriesOver, seriesGameLine, seriesLabel, seriesWinLine } from '../series/series.component';
import { otherTeam, teamName, teamTag, winningTeams } from '../../core/teams';
import { TeamId } from '../../core/models';

export interface Standing {
  player: PublicPlayer;
  /** Join order, for the avatar colour. */
  seat: number;
  rank: number;
  isWinner: boolean;
  isMe: boolean;
  /** Joined by invite link without an account. */
  isGuest: boolean;
  /** "Easy bot" for a practice bot, null for a person. */
  bot: string | null;
  /** "4 of 5 lines · away" */
  detail: string;
}

/**
 * Still paper confetti around the winner (prototype positions). Shown only
 * under reduced motion (by the stylesheet), where the canvas burst is skipped.
 */
const CONFETTI = [
  { left: 8, top: 30, r: 20, c: 1 },
  { left: 18, top: 90, r: -30, c: 3 },
  { left: 30, top: 18, r: 50, c: 2 },
  { left: 70, top: 24, r: -40, c: 5 },
  { left: 82, top: 80, r: 15, c: 4 },
  { left: 91, top: 34, r: -60, c: 1 },
  { left: 60, top: 120, r: 70, c: 3 },
  { left: 12, top: 150, r: -10, c: 6 },
].map((p) => ({ ...p, r: `${p.r}deg`, c: `var(--p${p.c})` }));

/** End-of-game screen: winners, final standings, Play again (host) and Back to lobby. */
@Component({
  selector: 'app-game-over',
  imports: [TPipe, NgTemplateOutlet, RouterLink, AvatarComponent, IconComponent, SeriesTableComponent, DailyResultsComponent, ShareResultButtonComponent],
  host: { style: 'display:contents' },
  template: `
    <main class="main over" [class.over--still]="!burstDrawn" aria-labelledby="over-heading">
      <!-- Effects Full: the canvas burst. Reduced: the still paper confetti (over--still). Off: none at all. -->
      @if (winners().length && effects.on()) {
        <canvas class="burst" aria-hidden="true" #burst></canvas>
        <div class="confetti" aria-hidden="true">
          @for (c of confetti; track $index) {
            <i [style.left.%]="c.left" [style.top.px]="c.top" [style.--r]="c.r" [style.--c]="c.c"></i>
          }
        </div>
      }
      <section class="hero">
        @if (winners().length) {
          <div class="hero__duo">
            @for (w of winners(); track w.userId) {
              <span style="position: relative">
                <app-avatar size="lg" [name]="w.displayName" [seat]="seatOf(w)" [avatar]="w.avatar" />
                <span class="crown"><svg icon="crown" /></span>
              </span>
            }
          </div>
          <span class="stamp js-stamp" [attr.data-team]="winTeams().length === 1 ? winTeams()[0] : null">{{ stamp() }}</span>
        }
        @if (nearMiss()) {
          <span class="so-close js-so-close" [class.so-close--shake]="effects.motion()">{{ 'go.soClose' | t }}</span>
        }
        <h1 id="over-heading" class="over__h" tabindex="-1" #heading>{{ headline() }}</h1>
        <p class="over__sub" [innerHTML]="subline()"></p>
        @if (pattern() !== 'classic') {<p class="sm muted over__pattern js-over-pattern">{{ 'pat.wonWith' | t: { name: (patternKey() | t) } }}</p>}
        <ng-content select="[overExtra]" />
        @if (seriesNext(); as next) {
          <p class="sm muted over__series js-series-next">{{ next }}</p>
        }
        @if (offline()) {
          <p class="sm muted js-practice">{{ 'go.offlineNote' | t }}</p>
        } @else if (practice() && !daily()) {
          <p class="sm muted js-practice">{{ 'go.practiceNote' | t }}</p>
        }
      </section>

      <!-- The series is played out first: the full result shows only once it is won. -->
      @if (seriesWon() && series(); as sr) {
        <section class="card series-over is-won js-series-over" aria-labelledby="series-over-h">
          <div class="series-over__crown" aria-hidden="true"><svg icon="crown" /></div>
          <h2 class="series-over__h js-series-win" id="series-over-h">{{ winLine() }}</h2>
          <p class="vh" role="status">{{ seriesStatus() }}</p>
          <app-series-table [series]="sr" [meId]="meId()" [players]="players()" />
        </section>
      }

      <ol class="card stand" [attr.aria-label]="'go.standings' | t">
        @for (s of standings(); track s.player.userId) {
          <li [class.me]="s.isMe">
            <span class="rk num">{{ s.rank }}</span>
            @if (canOpenProfile(s)) {
              <a class="stand__who js-standing-profile" [routerLink]="['/profile', s.player.userId]" [attr.aria-label]="'go.profileOf' | t: { name: s.player.displayName }">
                <ng-container *ngTemplateOutlet="who; context: { $implicit: s }" />
              </a>
            } @else {
              <ng-container *ngTemplateOutlet="who; context: { $implicit: s }" />
            }
            @if (s.isWinner) {<span class="win">{{ 'go.winner' | t }}</span>}
          </li>
        }
      </ol>
      <ng-template #who let-s>
        <app-avatar size="sm" [name]="s.player.displayName" [seat]="s.seat" [avatar]="s.player.avatar" [away]="s.player.quit || s.player.away" />
        <span class="nm">
          {{ s.player.displayName }}
          @if (s.isMe) {<span class="chip chip--you">{{ 'pl.you' | t }}</span>}
          @if (s.isGuest) {<span class="chip chip--guest">{{ 'pl.guest' | t }}</span>}
          @if (s.bot) {<span class="chip chip--bot">{{ s.bot }}</span>}
          @if (s.player.team) {<span class="chip chip--team js-team-chip" [attr.data-team]="s.player.team">{{ teamLabel(s.player.team) }}</span>}
          <small>{{ s.detail }}</small>
        </span>
      </ng-template>

      @if (daily(); as d) {
        <app-daily-results [daily]="d" [won]="iWon()" [calls]="calledNumbers().length" [guest]="guest()" (practice)="dailyPractice.emit()" />
      }

      <div class="over__acts">
        @if (daily()) {
        } @else if (isHost()) {
          <button type="button" class="btn btn--primary btn--block js-again" (click)="playAgain.emit()">
            <svg [icon]="seriesWon() ? 'crown' : 'replay'" />{{ againLabel() }}
          </button>
        } @else if (hostLeft()) {
          <p class="notice js-host-left" role="status">
            <svg icon="info" /><span>{{ 'go.hostLeft' | t }}</span>
          </p>
        } @else {
          <p class="notice" role="status">
            <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
            <span>{{ (seriesWon() ? 'go.hostNewSeries' : 'go.hostNewRound') | t: { host: hostName() || i18n.t('room.theHost') } }}</span>
          </p>
        }
        @if (shareData(); as card) {
          <app-share-result-button [data]="card" />
        }
        <button type="button" class="btn btn--block js-lobby" (click)="backToLobby.emit()">{{ (guest() ? 'go.leaveRoom' : offline() ? 'go.backOffline' : 'go.backLobby') | t }}</button>
      </div>
    </main>
  `,
  styles: `
    /* Reduced effects (or the system's reduced motion): the still paper confetti instead of the burst. */
    .over--still .confetti{display:block}
    .over--still .burst{display:none}
    .stamp[data-team="red"]{background:var(--team-red)}
    .stamp[data-team="blue"]{background:var(--team-blue)}
    .so-close{display:inline-block;margin-top:8px;padding:4px 12px;border-radius:var(--r-pill);background:var(--warn-bg);color:var(--warn-fg);
      font-weight:800;font-size:13px;letter-spacing:.04em;border:var(--bw-line) solid var(--edge)}
    .so-close--shake{animation:so-shake .5s .3s ease-in-out both}
    @keyframes so-shake{0%,100%{transform:none}20%{transform:translateX(-5px) rotate(-2deg)}40%{transform:translateX(5px) rotate(2deg)}60%{transform:translateX(-3px)}80%{transform:translateX(3px)}}
    @media (prefers-reduced-motion:reduce){.so-close--shake{animation:none}}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameOverComponent implements AfterViewInit {
  readonly players = input.required<PublicPlayer[]>();
  readonly winnerUserIds = input<string[]>([]);
  /**
   * Who completed the winning lines (5, or 6 on 6x6). Outside teams the same as the winners; in a
   * teams game the winners are the finishers' whole teams. Empty when a team
   * won because the other one left. Missing: same as the winners.
   */
  readonly finisherUserIds = input<string[] | null>(null);
  /** Teams mode: the result is told per team ("Red team wins!"). */
  readonly teams = input(false);
  readonly meId = input<string | null>(null);
  /** Guests see no profiles; accounts can open any other account's (not a guest's or a bot's). */
  private readonly viewerIsGuest = inject(AuthService).isGuest;
  readonly isHost = input(false);
  /** A guest has no lobby: the button leaves the room instead. */
  readonly guest = input(false);
  readonly adminUserId = input<string | null>(null);
  /** A bot played: nothing is recorded. */
  readonly practice = input(false);
  /** Played in this tab with no server: kept in the device's offline games only. */
  readonly offline = input(false);
  /** Nobody hosts this room any more: no Play again for anyone. */
  readonly hostLeft = input(false);
  /** Every call of the game, to say which call the game ended on and who made it. */
  readonly calls = input<CallRecord[]>([]);
  /** My own board and the called numbers, to tell a player one short which numbers would have finished it. */
  readonly yourLayout = input<(number | null)[]>([]);
  /** Lines that win this room's board: 5 on 5x5, 6 on 6x6. */
  readonly linesToWin = input(LINES_TO_WIN);
  /** The room's winning shape; in a pattern game `linesToWin` is its cell count and every count is cells. */
  readonly pattern = input<WinPattern>('classic');
  protected readonly patternKey = computed(() => patternNameKey(this.pattern()));
  readonly calledNumbers = input<number[]>([]);
  /** The room's best-of series with this game counted, or null when series play is off. */
  readonly series = input<PublicSeries | null>(null);

  /** The room's settings, for the modes on the share card (Speed, Blind). */
  readonly settings = input<RoomSettings | null>(null);

  /** Set in a daily challenge room: shows the daily result instead of next-round controls. */
  readonly daily = input<PublicDaily | null>(null);
  readonly playAgain = output<void>();
  readonly dailyPractice = output<void>();
  readonly backToLobby = output<void>();

  readonly confetti = CONFETTI;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly burst = viewChild<ElementRef<HTMLCanvasElement>>('burst');
  private readonly bursts = inject(ConfettiService);
  protected readonly effects = inject(EffectsSettingsService);
  protected readonly i18n = inject(I18nService);
  /** The canvas burst plays (Effects on Full, motion allowed); otherwise the still confetti shows, unless Effects is Off. */
  protected readonly burstDrawn = this.bursts.canBurst();
  private stopBurst: (() => void) | null = null;

  constructor() {
    // Leaving the room or starting a new round removes this screen: stop the animation with it.
    inject(DestroyRef).onDestroy(() => this.stopBurst?.());
  }

  readonly winners = computed(() => {
    const ids = new Set(this.winnerUserIds());
    return this.players().filter((p) => ids.has(p.userId));
  });
  /** Who got BINGO: the winners outside teams, the finishing teammates in a teams game. */
  readonly finishers = computed(() => {
    const ids = new Set(this.finisherUserIds() ?? this.winnerUserIds());
    return this.players().filter((p) => ids.has(p.userId));
  });
  /** Teams mode: the winning team, or both for a draw. Empty outside teams. */
  readonly winTeams = computed(() => (this.teams() ? winningTeams(this.players(), this.winnerUserIds()) : []));
  protected teamLabel(team: TeamId): string {
    return teamName(team, this.i18n.lang());
  }
  readonly stamp = computed(() => {
    const teams = this.winTeams();
    const lang = this.i18n.lang();
    if (teams.length === 1) return translate(lang, 'go.stampTeam', { team: teamTag(teams[0], lang) });
    if (teams.length > 1) return translate(lang, 'go.stampDraw');
    return translate(lang, this.winners().length > 1 ? 'go.stampCo' : 'go.stamp');
  });

  readonly me = computed(() => this.players().find((p) => p.userId === this.meId()) ?? null);
  readonly iWon = computed(() => this.winners().some((w) => w.userId === this.meId()));
  /**
   * "So close!": I was still playing, had 4 of 5 lines, and someone else won.
   * Uses only my own public line count. Not with Effects off.
   */
  readonly nearMiss = computed(() => {
    const me = this.me();
    if (!this.effects.on() || !me || me.quit || this.iWon() || !this.winners().length) return false;
    const toWin = this.linesToWin();
    return Math.min(me.linesCompleted ?? 0, toWin) === toWin - 1;
  });
  readonly seriesWon = computed(() => isSeriesOver(this.series()));
  /** "Ann wins the series 3–1" once this game decided it. */
  readonly winLine = computed(() => seriesWinLine(this.series(), this.meId(), this.players(), this.i18n.lang()));
  readonly againLabel = computed(() => this.i18n.t(this.seriesWon() ? 'go.newSeries' : 'go.playAgain'));
  /** Read out once with the series result: every player's wins. */
  readonly seriesStatus = computed(() => {
    const s = this.series();
    return s ? seriesLabel(s, this.meId(), this.i18n.lang()) : '';
  });
  /**
   * Mid-series, one small line under the result instead of a running score:
   * "Game 2 of 5 · next game starts soon" (no promise once the host has left).
   */
  readonly seriesNext = computed(() => {
    const s = this.series();
    if (!s || this.seriesWon() || s.games < 1) return '';
    const line = seriesGameLine(s, this.i18n.lang());
    return this.hostLeft() ? line : `${line} · ${this.i18n.t('go.nextSoon')}`;
  });
  readonly hostName = computed(() => this.players().find((p) => p.userId === this.adminUserId())?.displayName ?? '');

  readonly headline = computed(() => {
    const winners = this.winners();
    const lang = this.i18n.lang();
    if (!winners.length) return translate(lang, 'go.gameOver');
    const teams = this.winTeams();
    if (teams.length === 1) return translate(lang, 'go.teamWins', { team: teamTag(teams[0], lang) });
    if (teams.length > 1) return translate(lang, 'go.draw');
    if (this.iWon() && winners.length === 1) return translate(lang, 'go.youWin');
    const you = translate(lang, 'common.you');
    const names = winners.map((w) => (w.userId === this.meId() ? you : w.displayName));
    // Keep "You" first: "You & Priya win".
    names.sort((a, b) => Number(b === you) - Number(a === you));
    return winners.length > 1 ? translate(lang, 'go.winMany', { names: joinNamesIn(lang, names) }) : translate(lang, 'go.winOne', { name: names[0] });
  });

  /**
   * How it ended, in plain words: who got BINGO (co-winners named together),
   * the last call and who made it (or that it was auto-called), and for
   * anyone else their lines and the numbers that would have made their fifth.
   * Only facts every player already saw are used: the last call is named as
   * the last call, not as the winning one.
   * Trusted markup: only numbers and our own words are interpolated (names are escaped).
   */
  readonly subline = computed(() => {
    const winners = this.winners();
    const toWin = this.linesToWin();
    const lang = this.i18n.lang();
    if (!winners.length) {
      const words = lang === 'hi' ? LINE_COUNT_WORDS_HI : LINE_COUNT_WORDS;
      return translate(lang, 'go.nobody', { n: words[toWin] ?? toWin });
    }
    if (this.winTeams().length) return this.teamSubline();
    // Won by default: everyone else quit before anyone finished the last line.
    if (winners.every((w) => (w.linesCompleted ?? 0) < toWin)) {
      return this.iWon() ? translate(lang, 'go.leftYours') : translate(lang, 'go.lastLeft', { name: escapeHtml(winners[0].displayName) });
    }
    const meId = this.meId();
    const you = translate(lang, 'common.you');
    const names = winners.map((w) => (w.userId === meId ? you : escapeHtml(w.displayName)));
    names.sort((a, b) => Number(b === you) - Number(a === you));
    const who =
      winners.length > 1
        ? translate(lang, 'go.gotTogether', { names: listWithIn(lang, names, 'and') })
        : translate(lang, names[0] === you ? 'go.gotYou' : 'go.got', { name: names[0] });
    return [who, this.lastCallText(), this.myShortfall()].filter(Boolean).join(' ');
  });

  /**
   * Teams: who got BINGO for which team ("Ann got BINGO for the Red team."),
   * both teams' finishers for a draw, or that the other team left.
   */
  private teamSubline(): string {
    const teams = this.winTeams();
    const finishers = this.finishers();
    const lang = this.i18n.lang();
    if (!finishers.length) {
      const lost = teams.length === 1 ? otherTeam(teams[0]) : null;
      return lost
        ? translate(lang, 'go.teamLeft', { lost: teamName(lost, lang), won: teamName(teams[0], lang) })
        : translate(lang, 'go.otherLeft');
    }
    const meId = this.meId();
    const you = translate(lang, 'common.you');
    const nameOf = (p: PublicPlayer) => (p.userId === meId ? you : escapeHtml(p.displayName));
    const youFirst = (a: string, b: string) => Number(b === you) - Number(a === you);
    let who: string;
    if (teams.length === 1) {
      const names = finishers.map(nameOf).sort(youFirst);
      who = translate(lang, 'go.teamGot', { names: listWithIn(lang, names, 'and'), team: teamName(teams[0], lang) });
    } else {
      const names = finishers
        .map((p) => `${nameOf(p)} (${p.team ? teamName(p.team, lang) : ''})`)
        .sort((a, b) => youFirst(a.split(' ')[0], b.split(' ')[0]));
      who = translate(lang, 'go.sameCall', { names: listWithIn(lang, names, 'and') });
    }
    return [who, this.lastCallText(), this.myShortfall()].filter(Boolean).join(' ');
  }

  /** "Last call: 21 by Ann (call 21)." or "Last call: 21, auto-called for you (call 21)." */
  private lastCallText(): string {
    const calls = this.calls();
    const last = calls.at(-1);
    if (!last) return '';
    const lang = this.i18n.lang();
    const mine = last.byUserId === this.meId();
    const name = escapeHtml(this.players().find((p) => p.userId === last.byUserId)?.displayName ?? translate(lang, 'go.someoneLeft'));
    const n = `<b>${last.number}</b>`;
    const what = last.auto
      ? translate(lang, mine ? 'go.autoYou' : 'go.autoFor', { n, by: name })
      : translate(lang, mine ? 'go.byYou' : 'go.by', { n, by: name });
    return translate(lang, 'go.lastCall', { what, n: calls.length });
  }

  /** "You had 4 of 5 lines: 17 would have made your fifth." for a player still in who didn't win. */
  private myShortfall(): string {
    const me = this.me();
    if (!me || me.quit || this.iWon()) return '';
    const toWin = this.linesToWin();
    const lines = Math.min(me.linesCompleted ?? 0, toWin);
    const lang = this.i18n.lang();
    const pattern = this.pattern();
    const had = translate(lang, pattern === 'classic' ? 'go.had' : 'go.hadCells', { n: lines, max: toWin });
    const layout = this.yourLayout();
    const called = this.calledNumbers();
    if (lines !== toWin - 1 || !layout.length) return had;
    const calledSet = new Set(called);
    if (pattern !== 'classic') {
      // The one pattern cell still open.
      const size = layout.length === 36 ? 6 : 5;
      const open = patternCells(pattern, size).map((c) => layout[c]).filter((n): n is number => n !== null && !calledSet.has(n));
      return open.length === 1 ? translate(lang, 'go.hadCellsFinish', { n: lines, max: toWin, number: open[0] }) : had;
    }
    const finishing = layout
      .filter((n): n is number => n !== null && !calledSet.has(n))
      .filter((n) => completedLines(layout, [...called, n]).length >= toWin)
      .sort((a, b) => a - b);
    if (!finishing.length) return had;
    const ord = lang === 'hi' || toWin === 5 || toWin === 6 ? translate(lang, toWin === 5 ? 'go.ord5' : toWin === 6 ? 'go.ord6' : 'go.ordN', { n: toWin }) : `${toWin}th`;
    return translate(lang, 'go.hadFinish', { n: lines, max: toWin, numbers: listWithIn(lang, finishing.map(String), 'or'), ord });
  }

  readonly standings = computed<Standing[]>(() => {
    const winnerIds = new Set(this.winnerUserIds());
    const me = this.meId();
    const seats = new Map(this.players().map((p, i) => [p.userId, i]));
    const sorted = [...this.players()].sort(
      (a, b) =>
        Number(winnerIds.has(b.userId)) - Number(winnerIds.has(a.userId)) ||
        (b.linesCompleted ?? 0) - (a.linesCompleted ?? 0) ||
        Number(a.quit) - Number(b.quit) ||
        a.displayName.localeCompare(b.displayName),
    );
    // Competition ranking: equal lines (and equal winner status) share a rank.
    let rank = 0;
    return sorted.map((p, i) => {
      const prev = sorted[i - 1];
      const tied =
        prev && prev.linesCompleted === p.linesCompleted && winnerIds.has(prev.userId) === winnerIds.has(p.userId);
      if (!tied) rank = i + 1;
      const toWin = this.linesToWin();
      const lang = this.i18n.lang();
      const lines = translate(lang, this.pattern() === 'classic' ? 'pl.linesOf' : 'pat.cellsOf', { n: Math.min(p.linesCompleted ?? 0, toWin), max: toWin });
      const note = p.quit ? ` · ${translate(lang, 'go.quit')}` : presenceOf(p) === 'away' ? ` · ${translate(lang, 'go.away')}` : '';
      const used = p.hintsUsed ?? 0;
      const hints = used > 0 ? ` · ${translatePlural(lang, 'go.usedHints', used)}` : '';
      return {
        player: p,
        seat: seats.get(p.userId) ?? 0,
        rank,
        isWinner: winnerIds.has(p.userId),
        isMe: p.userId === me,
        isGuest: p.guest === true,
        bot: botTag(p, this.i18n.lang()),
        detail: lines + note + hints,
      };
    });
  });

  /**
   * The share card's content: the result everyone sees plus MY final board.
   * Built from this component's own inputs only, and none of those carries
   * another player's board or any God mode data. Null when I have no board here.
   */
  readonly shareData = computed<ShareCardData | null>(() => {
    const layout = this.yourLayout();
    const meId = this.meId();
    if (!meId || (layout.length !== 25 && layout.length !== 36) || !this.players().some((p) => p.userId === meId)) return null;
    const lang = this.i18n.lang();
    const teams = this.winTeams();
    return buildShareCardData({
      lang,
      date: new Date(),
      winnerNames: teams.length ? teams.map((t) => teamTag(t, lang)) : this.winners().map((w) => w.displayName),
      rank: this.standings().find((s) => s.isMe)?.rank ?? null,
      playerCount: this.players().length,
      calls: this.calls().length || this.calledNumbers().length,
      teams: this.teams(),
      speed: isSpeed(this.settings()),
      blind: this.settings()?.blind === true,
      pattern: this.pattern(),
      layout,
      called: this.calledNumbers(),
    });
  });

  seatOf(p: PublicPlayer): number {
    return this.players().indexOf(p);
  }

  ngAfterViewInit(): void {
    // Move focus to the result so screen-reader and keyboard users land on it.
    this.heading()?.nativeElement.focus({ preventScroll: true });
    // A big burst for the winner(s), co-winners included; a small one for everyone else.
    const canvas = this.burst()?.nativeElement;
    if (canvas) this.stopBurst = this.bursts.celebrate(canvas, this.iWon() ? 'big' : 'light');
  }

  protected canOpenProfile(s: Standing): boolean {
    return !this.viewerIsGuest && !s.isGuest && !s.bot;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
