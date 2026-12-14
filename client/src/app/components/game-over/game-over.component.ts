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
import { CallRecord, PublicDaily, PublicPlayer, PublicSeries } from '../../core/models';
import { DailyResultsComponent } from '../daily/daily-results.component';
import { LINES_TO_WIN, completedLines, presenceOf } from '../../core/game-rules';

const LINE_COUNT_WORDS: Record<number, string> = { 5: 'five', 6: 'six' };
const LINE_ORDINALS: Record<number, string> = { 5: 'fifth', 6: 'sixth' };
import { AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { joinNames } from '../shared/names';
import { botTag } from '../shared/bots';
import { SeriesTableComponent, isSeriesOver, seriesGameLine, seriesLabel, seriesWinLine } from '../series/series.component';
import { otherTeam, teamName, winningTeams } from '../../core/teams';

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
  imports: [NgTemplateOutlet, RouterLink, AvatarComponent, IconComponent, SeriesTableComponent, DailyResultsComponent],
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
          <span class="so-close js-so-close" [class.so-close--shake]="effects.motion()">So close!</span>
        }
        <h1 id="over-heading" class="over__h" tabindex="-1" #heading>{{ headline() }}</h1>
        <p class="over__sub" [innerHTML]="subline()"></p>
        <ng-content select="[overExtra]" />
        @if (seriesNext(); as next) {
          <p class="sm muted over__series js-series-next">{{ next }}</p>
        }
        @if (offline()) {
          <p class="sm muted js-practice">Offline game: kept on this device only, not in your history or stats.</p>
        } @else if (practice() && !daily()) {
          <p class="sm muted js-practice">Practice game with a bot: not saved to anyone's history or stats.</p>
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

      <ol class="card stand" aria-label="Final standings">
        @for (s of standings(); track s.player.userId) {
          <li [class.me]="s.isMe">
            <span class="rk num">{{ s.rank }}</span>
            @if (canOpenProfile(s)) {
              <a class="stand__who js-standing-profile" [routerLink]="['/profile', s.player.userId]" [attr.aria-label]="'Profile of ' + s.player.displayName">
                <ng-container *ngTemplateOutlet="who; context: { $implicit: s }" />
              </a>
            } @else {
              <ng-container *ngTemplateOutlet="who; context: { $implicit: s }" />
            }
            @if (s.isWinner) {<span class="win">Winner</span>}
          </li>
        }
      </ol>
      <ng-template #who let-s>
        <app-avatar size="sm" [name]="s.player.displayName" [seat]="s.seat" [avatar]="s.player.avatar" [away]="s.player.quit || s.player.away" />
        <span class="nm">
          {{ s.player.displayName }}
          @if (s.isMe) {<span class="chip chip--you">You</span>}
          @if (s.isGuest) {<span class="chip chip--guest">Guest</span>}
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
            <svg icon="info" /><span>The host left, so this room has no next round. Leave when you're done.</span>
          </p>
        } @else {
          <p class="notice" role="status">
            <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
            <span>{{ (hostName() || 'The host') + (seriesWon() ? ' can start a new series.' : ' can start a new round.') }}</span>
          </p>
        }
        <button type="button" class="btn btn--block js-lobby" (click)="backToLobby.emit()">{{ guest() ? 'Leave room' : offline() ? 'Back to offline games' : 'Back to lobby' }}</button>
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
  readonly calledNumbers = input<number[]>([]);
  /** The room's best-of series with this game counted, or null when series play is off. */
  readonly series = input<PublicSeries | null>(null);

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
  protected readonly teamLabel = teamName;
  readonly stamp = computed(() => {
    const teams = this.winTeams();
    if (teams.length === 1) return `Bingo · ${teamName(teams[0])} team`;
    if (teams.length > 1) return 'Bingo · draw';
    return this.winners().length > 1 ? 'Bingo · co-winners' : 'Bingo';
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
  readonly winLine = computed(() => seriesWinLine(this.series(), this.meId(), this.players()));
  readonly againLabel = computed(() => (this.seriesWon() ? 'New series' : 'Play again'));
  /** Read out once with the series result: every player's wins. */
  readonly seriesStatus = computed(() => {
    const s = this.series();
    return s ? seriesLabel(s, this.meId()) : '';
  });
  /**
   * Mid-series, one small line under the result instead of a running score:
   * "Game 2 of 5 · next game starts soon" (no promise once the host has left).
   */
  readonly seriesNext = computed(() => {
    const s = this.series();
    if (!s || this.seriesWon() || s.games < 1) return '';
    const line = seriesGameLine(s);
    return this.hostLeft() ? line : `${line} · next game starts soon`;
  });
  readonly hostName = computed(() => this.players().find((p) => p.userId === this.adminUserId())?.displayName ?? '');

  readonly headline = computed(() => {
    const winners = this.winners();
    if (!winners.length) return 'Game over';
    const teams = this.winTeams();
    if (teams.length === 1) return `${teamName(teams[0])} team wins!`;
    if (teams.length > 1) return "It's a draw!";
    if (this.iWon() && winners.length === 1) return 'You win!';
    const names = winners.map((w) => (w.userId === this.meId() ? 'You' : w.displayName));
    // Keep "You" first: "You & Priya win".
    names.sort((a, b) => Number(b === 'You') - Number(a === 'You'));
    return winners.length > 1 ? `${joinNames(names)} win` : `${names[0]} wins`;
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
    if (!winners.length) return `Nobody finished ${LINE_COUNT_WORDS[toWin] ?? toWin} lines.`;
    if (this.winTeams().length) return this.teamSubline();
    // Won by default: everyone else quit before anyone finished the last line.
    if (winners.every((w) => (w.linesCompleted ?? 0) < toWin)) {
      return this.iWon() ? 'Everyone else left, so the game is yours.' : `${escapeHtml(winners[0].displayName)} was the last player left.`;
    }
    const meId = this.meId();
    const names = winners.map((w) => (w.userId === meId ? 'You' : escapeHtml(w.displayName)));
    names.sort((a, b) => Number(b === 'You') - Number(a === 'You'));
    const who = winners.length > 1 ? `${listWith(names, 'and')} got BINGO together.` : `${names[0]} got BINGO.`;
    return [who, this.lastCallText(), this.myShortfall()].filter(Boolean).join(' ');
  });

  /**
   * Teams: who got BINGO for which team ("Ann got BINGO for the Red team."),
   * both teams' finishers for a draw, or that the other team left.
   */
  private teamSubline(): string {
    const teams = this.winTeams();
    const finishers = this.finishers();
    if (!finishers.length) {
      const lost = teams.length === 1 ? otherTeam(teams[0]) : null;
      return lost ? `The ${teamName(lost)} team left, so the game goes to ${teamName(teams[0])}.` : 'The other team left.';
    }
    const meId = this.meId();
    const nameOf = (p: PublicPlayer) => (p.userId === meId ? 'You' : escapeHtml(p.displayName));
    const youFirst = (a: string, b: string) => Number(b === 'You') - Number(a === 'You');
    let who: string;
    if (teams.length === 1) {
      const names = finishers.map(nameOf).sort(youFirst);
      who = `${listWith(names, 'and')} got BINGO for the ${teamName(teams[0])} team.`;
    } else {
      const names = finishers.map((p) => `${nameOf(p)} (${p.team ? teamName(p.team) : ''})`).sort((a, b) => youFirst(a.split(' ')[0], b.split(' ')[0]));
      who = `${listWith(names, 'and')} got BINGO on the same call.`;
    }
    return [who, this.lastCallText(), this.myShortfall()].filter(Boolean).join(' ');
  }

  /** "Last call: 21 by Ann (call 21)." or "Last call: 21, auto-called for you (call 21)." */
  private lastCallText(): string {
    const calls = this.calls();
    const last = calls.at(-1);
    if (!last) return '';
    const by =
      last.byUserId === this.meId()
        ? 'you'
        : escapeHtml(this.players().find((p) => p.userId === last.byUserId)?.displayName ?? 'someone who left');
    const what = last.auto ? `<b>${last.number}</b>, auto-called for ${by}` : `<b>${last.number}</b> by ${by}`;
    return `Last call: ${what} (call ${calls.length}).`;
  }

  /** "You had 4 of 5 lines: 17 would have made your fifth." for a player still in who didn't win. */
  private myShortfall(): string {
    const me = this.me();
    if (!me || me.quit || this.iWon()) return '';
    const toWin = this.linesToWin();
    const lines = Math.min(me.linesCompleted ?? 0, toWin);
    const had = `You had ${lines} of ${toWin} lines`;
    const layout = this.yourLayout();
    const called = this.calledNumbers();
    if (lines !== toWin - 1 || !layout.length) return `${had}.`;
    const calledSet = new Set(called);
    const finishing = layout
      .filter((n): n is number => n !== null && !calledSet.has(n))
      .filter((n) => completedLines(layout, [...called, n]).length >= toWin)
      .sort((a, b) => a - b);
    if (!finishing.length) return `${had}.`;
    return `${had}: ${listWith(finishing.map(String), 'or')} would have made your ${LINE_ORDINALS[toWin] ?? `${toWin}th`}.`;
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
      const lines = `${Math.min(p.linesCompleted ?? 0, toWin)} of ${toWin} lines`;
      const note = p.quit ? ' · quit' : presenceOf(p) === 'away' ? ' · away' : '';
      const used = p.hintsUsed ?? 0;
      const hints = used > 0 ? ` · used ${used} ${used === 1 ? 'hint' : 'hints'}` : '';
      return {
        player: p,
        seat: seats.get(p.userId) ?? 0,
        rank,
        isWinner: winnerIds.has(p.userId),
        isMe: p.userId === me,
        isGuest: p.guest === true,
        bot: botTag(p),
        detail: lines + note + hints,
      };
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

/** ["A","B","C"] -> "A, B and C" (or "or"). */
function listWith(items: string[], word: 'and' | 'or'): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
