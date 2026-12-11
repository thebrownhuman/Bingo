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
import { ConfettiService } from '../../core/confetti.service';
import { CallRecord, PublicPlayer } from '../../core/models';
import { LINES_TO_WIN, presenceOf } from '../../core/game-rules';
import { AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { joinNames } from '../shared/names';
import { botTag } from '../shared/bots';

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
  imports: [AvatarComponent, IconComponent],
  host: { style: 'display:contents' },
  template: `
    <main class="main over" aria-labelledby="over-heading">
      @if (winners().length) {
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
                <app-avatar size="lg" [name]="w.displayName" [seat]="seatOf(w)" />
                <span class="crown"><svg icon="crown" /></span>
              </span>
            }
          </div>
          <span class="stamp">{{ winners().length > 1 ? 'Bingo · co-winners' : 'Bingo' }}</span>
        }
        <h1 id="over-heading" class="over__h" tabindex="-1" #heading>{{ headline() }}</h1>
        <p class="over__sub" [innerHTML]="subline()"></p>
        @if (practice()) {
          <p class="sm muted js-practice">Practice game with a bot: not saved to anyone's history or stats.</p>
        }
      </section>

      <ol class="card stand" aria-label="Final standings">
        @for (s of standings(); track s.player.userId) {
          <li [class.me]="s.isMe">
            <span class="rk num">{{ s.rank }}</span>
            <app-avatar size="sm" [name]="s.player.displayName" [seat]="s.seat" [away]="s.player.quit || s.player.away" />
            <span class="nm">
              {{ s.player.displayName }}
              @if (s.isMe) {<span class="chip chip--you">You</span>}
              @if (s.isGuest) {<span class="chip chip--guest">Guest</span>}
              @if (s.bot) {<span class="chip chip--bot">{{ s.bot }}</span>}
              <small>{{ s.detail }}</small>
            </span>
            @if (s.isWinner) {<span class="win">Winner</span>}
          </li>
        }
      </ol>

      <div class="over__acts">
        @if (isHost()) {
          <button type="button" class="btn btn--primary btn--block js-again" (click)="playAgain.emit()">
            <svg icon="replay" />Play again
          </button>
        } @else if (hostLeft()) {
          <p class="notice js-host-left" role="status">
            <svg icon="info" /><span>The host left, so this room has no next round. Leave when you're done.</span>
          </p>
        } @else {
          <p class="notice" role="status">
            <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
            <span>{{ hostName() ? hostName() + ' can start a new round.' : 'The host can start a new round.' }}</span>
          </p>
        }
        <button type="button" class="btn btn--block js-lobby" (click)="backToLobby.emit()">{{ guest() ? 'Leave room' : 'Back to lobby' }}</button>
      </div>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameOverComponent implements AfterViewInit {
  readonly players = input.required<PublicPlayer[]>();
  readonly winnerUserIds = input<string[]>([]);
  readonly meId = input<string | null>(null);
  readonly isHost = input(false);
  /** A guest has no lobby: the button leaves the room instead. */
  readonly guest = input(false);
  readonly adminUserId = input<string | null>(null);
  /** A bot played: nothing is recorded. */
  readonly practice = input(false);
  /** Nobody hosts this room any more: no Play again for anyone. */
  readonly hostLeft = input(false);
  /** Every call of the game, to say on which call the game was won. */
  readonly calls = input<CallRecord[]>([]);

  readonly playAgain = output<void>();
  readonly backToLobby = output<void>();

  readonly confetti = CONFETTI;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly burst = viewChild<ElementRef<HTMLCanvasElement>>('burst');
  private readonly bursts = inject(ConfettiService);
  private stopBurst: (() => void) | null = null;

  constructor() {
    // Leaving the room or starting a new round removes this screen: stop the animation with it.
    inject(DestroyRef).onDestroy(() => this.stopBurst?.());
  }

  readonly winners = computed(() => {
    const ids = new Set(this.winnerUserIds());
    return this.players().filter((p) => ids.has(p.userId));
  });

  readonly me = computed(() => this.players().find((p) => p.userId === this.meId()) ?? null);
  readonly iWon = computed(() => this.winners().some((w) => w.userId === this.meId()));
  readonly hostName = computed(() => this.players().find((p) => p.userId === this.adminUserId())?.displayName ?? '');

  readonly headline = computed(() => {
    const winners = this.winners();
    if (!winners.length) return 'Game over';
    if (this.iWon() && winners.length === 1) return 'You win!';
    const names = winners.map((w) => (w.userId === this.meId() ? 'You' : w.displayName));
    // Keep "You" first: "You & Priya win".
    names.sort((a, b) => Number(b === 'You') - Number(a === 'You'));
    return winners.length > 1 ? `${joinNames(names)} win` : `${names[0]} wins`;
  });

  /** Trusted markup: only numbers and our own words are interpolated (names are escaped). */
  readonly subline = computed(() => {
    const winners = this.winners();
    const callNo = `<b>${this.calls().length}</b>`;
    if (!winners.length) return 'Nobody finished five lines.';
    // Won by default: everyone else quit before anyone finished line five.
    if (winners.every((w) => w.linesCompleted < LINES_TO_WIN)) {
      return this.iWon() ? 'Everyone else left, so the game is yours.' : `${escapeHtml(winners[0].displayName)} was the last player left.`;
    }
    if (winners.length > 1) {
      const who = this.iWon() ? 'You' : winners.length === 2 ? 'Both' : `All ${winners.length}`;
      const tail = this.iWon() && winners.length === 2
        ? `You and ${escapeHtml(winners.find((w) => w.userId !== this.meId())!.displayName)} finished`
        : `${who} finished`;
      return `${tail} line five on the same call: ${callNo}.`;
    }
    if (this.iWon()) return `You finished line five on call ${callNo}.`;
    const me = this.me();
    const mine = me && !me.quit ? ` You had ${Math.min(me.linesCompleted, LINES_TO_WIN)} of ${LINES_TO_WIN}.` : '';
    return `Line five on call ${callNo}.${mine}`;
  });

  readonly standings = computed<Standing[]>(() => {
    const winnerIds = new Set(this.winnerUserIds());
    const me = this.meId();
    const seats = new Map(this.players().map((p, i) => [p.userId, i]));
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
        prev && prev.linesCompleted === p.linesCompleted && winnerIds.has(prev.userId) === winnerIds.has(p.userId);
      if (!tied) rank = i + 1;
      const lines = `${Math.min(p.linesCompleted, LINES_TO_WIN)} of ${LINES_TO_WIN} lines`;
      const note = p.quit ? ' · quit' : presenceOf(p) === 'away' ? ' · away' : '';
      return {
        player: p,
        seat: seats.get(p.userId) ?? 0,
        rank,
        isWinner: winnerIds.has(p.userId),
        isMe: p.userId === me,
        isGuest: p.guest === true,
        bot: botTag(p),
        detail: lines + note,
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
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
