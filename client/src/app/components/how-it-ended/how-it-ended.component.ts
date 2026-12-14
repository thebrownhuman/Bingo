import { DIALOG_DATA } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { boardRows, boardSizeOfLayout, lettersFor, linesToWinFor } from '../../core/game-rules';
import { CallRecord, PublicPlayer, YourReplay } from '../../core/models';
import { ReplayStep, coachTips, replayStart, replaySteps } from '../../core/replay';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { nameFor } from '../called-numbers/called-numbers.component';
import { joinNames } from '../shared/names';
import { otherTeam, teamName, winningTeams } from '../../core/teams';

export interface HowItEndedData {
  players: PublicPlayer[];
  calls: CallRecord[];
  winnerUserIds: string[];
  /**
   * Who completed the winning lines (5, or 6 on 6x6); missing means the winners. In a teams game the
   * winners are the finishers' whole teams, but only a finisher's own board
   * got BINGO, so the replay and coach go by this list.
   */
  finisherUserIds?: string[];
  meId: string | null;
  /** Your own board as it ended (`yourReplay`); null when the server sent none, which replays `yourLayout`. */
  replay: YourReplay | null;
  /** The final board, used when there is no history. */
  yourLayout: (number | null)[];
}

/** Time per frame while playing. */
export const REPLAY_FRAME_MS = 1_200;

/**
 * "How it ended": your own board replayed call by call (prev, next, play and a
 * scrubber; arrow keys, Home and End), with lines drawn as they form, who made
 * each call, your line count, and the winner on the last frame. Below it, up to
 * three coach tips from your own calls (see core/replay.ts). Only your board and
 * the public calls are used.
 */
@Component({
  selector: 'app-how-it-ended',
  imports: [DialogShellComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKey($event)' },
  styles: `
    .hie{display:flex;flex-direction:column;gap:12px;min-width:0}
    .hie__step{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin:0}
    .hie__step b{font:700 var(--fs-md)/1.2 var(--font-display)}
    .hie__what{color:var(--ink-2);font-size:var(--fs-sm)}
    .hie__what b{color:var(--ink)}
    .hie__board{width:100%;max-width:360px;margin:0 auto}
    .hie__board .cell{font-size:clamp(15px,6cqw,26px)}
    .hie__board .board{--pad:8px;--gap:5px}
    .hie__lines{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0;font-size:var(--fs-sm);font-weight:600;color:var(--ink-2)}
    .hie__lines .letters{padding:0;gap:4px;grid-template-columns:repeat(5,28px)}
    .hie__lines .letters--6{grid-template-columns:repeat(6,28px)}
    .hie__board .board--6 .cell{font-size:clamp(13px,5cqw,22px)}
    .hie__lines .letter{width:28px;height:28px;font-size:15px}
    .hie__new{color:var(--red-text);font-weight:700}
    .hie__end{margin:0}
    .hie__ctl{display:grid;grid-template-columns:auto 1fr auto;gap:8px;align-items:center}
    .hie__play{justify-self:center;min-width:96px}
    .hie__scrub{width:100%;min-width:0;margin:0;accent-color:var(--red)}
    .hie__coach{margin:0;padding:0 0 0 18px;display:flex;flex-direction:column;gap:6px;font-size:var(--fs-sm);line-height:1.45}
    .hie__coach-h{font:700 var(--fs-md)/1.2 var(--font-display);margin:4px 0 0}
  `,
  template: `
    <app-dialog-shell class="dialog--full" wide closable heading="How it ended">
      <div class="hie">
        @if (start > 0) {
          <p class="notice js-resumed"><svg icon="info" /><span>Replay starts where the game resumed after a server update.</span></p>
        }
        <p class="hie__step">
          <b class="js-step">{{ stepTitle() }}</b>
          <span class="hie__what js-call" [innerHTML]="callText()"></span>
        </p>

        <div class="hie__board board-wrap">
          <div class="board" [class.board--6]="size === 6" role="img" [attr.aria-label]="boardLabel()">
            @for (row of rows(); track $index) {
              @for (c of row; track c.index) {
                <span class="cell" aria-hidden="true" [class.is-hit]="c.hit" [class.is-latest]="c.latest" [style.--r]="c.rotate"
                  ><span>{{ c.number }}</span></span
                >
              }
            }
            <svg class="strikes" [attr.viewBox]="'0 0 ' + size + ' ' + size" preserveAspectRatio="none" aria-hidden="true">
              @for (line of step().lines; track line.cells.join()) {
                <svg:line [attr.x1]="line.from[0]" [attr.y1]="line.from[1]" [attr.x2]="line.to[0]" [attr.y2]="line.to[1]" pathLength="1" />
              }
            </svg>
          </div>
        </div>

        <p class="hie__lines">
          <span class="letters" [class.letters--6]="size === 6" aria-hidden="true">
            @for (l of letters; track $index) {<span class="letter" [class.is-on]="$index < step().lineCount">{{ l }}</span>}
          </span>
          <span class="js-lines"><b>{{ step().lineCount }}</b> of {{ linesToWin }} lines</span>
          @if (step().newLines.length) {<span class="hie__new js-new-line">{{ step().newLines.length > 1 ? step().newLines.length + ' lines done!' : 'Line done!' }}</span>}
        </p>

        @if (isLast() && endText()) {
          <p class="notice hie__end js-end"><svg icon="trophy" /><span>{{ endText() }}</span></p>
        }

        <!-- Read out each step as it changes (buttons, keys, scrubber or play). -->
        <p class="vh" aria-live="polite">{{ announcement() }}</p>

        <div class="hie__ctl">
          <button type="button" class="icon-btn js-prev" aria-label="Previous call" [disabled]="index() === 0" (click)="prev()">
            <svg icon="back" />
          </button>
          <button type="button" class="btn btn--sm hie__play js-play" [attr.aria-pressed]="playing()" (click)="togglePlay()">
            @if (playing()) {<svg icon="pause" />Pause} @else {Play}
          </button>
          <button type="button" class="icon-btn js-next" aria-label="Next call" [disabled]="isLast()" (click)="next()">
            <svg icon="arrow" />
          </button>
        </div>
        <input
          type="range"
          class="hie__scrub js-scrub"
          min="0"
          [max]="lastIndex()"
          step="1"
          [value]="index()"
          aria-label="Call"
          [attr.aria-valuetext]="stepTitle()"
          (input)="seek($event)"
        />

        @if (tips().length) {
          <h3 class="hie__coach-h">Coach</h3>
          <ul class="hie__coach js-coach">
            @for (t of tips(); track $index) {<li>{{ t }}</li>}
          </ul>
        }
      </div>
    </app-dialog-shell>
  `,
})
export class HowItEndedComponent {
  protected readonly data = inject<HowItEndedData>(DIALOG_DATA);
  private readonly replay: YourReplay = this.data.replay ?? { initialLayout: [...this.data.yourLayout] };
  /** 5 or 6, from your board: a 6x6 board has 36 cells. */
  readonly size = boardSizeOfLayout(this.replay.initialLayout);
  readonly letters = lettersFor(this.size);
  readonly linesToWin = linesToWinFor(this.size);
  private readonly rowIndexes = boardRows(this.size);
  private readonly finisherIds = this.data.finisherUserIds ?? this.data.winnerUserIds;
  /** My own board got BINGO (in teams, a teammate's BINGO wins the game but not my board). */
  private readonly iWon = this.data.meId !== null && this.finisherIds.includes(this.data.meId);
  readonly steps: ReplayStep[] = replaySteps(this.replay, this.data.calls, this.iWon);
  /** Calls made before the replay starts: more than 0 only for a game resumed after a server restart. */
  readonly start = replayStart(this.replay, this.data.calls);
  readonly lastIndex = signal(this.steps.length - 1);
  /** Starts before the first call; Next or Play moves through the calls. */
  readonly index = signal(0);
  readonly playing = signal(false);
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly step = computed(() => this.steps[this.index()]);
  readonly isLast = computed(() => this.index() === this.lastIndex());
  readonly tips = computed(() =>
    this.data.meId
      ? coachTips({ replay: this.replay, calls: this.data.calls, meId: this.data.meId, iWon: this.iWon })
      : [],
  );

  readonly rows = computed(() => {
    const s = this.step();
    const called = new Set(s.called);
    const latest = s.call?.number ?? null;
    return this.rowIndexes.map((row) =>
      row.map((index) => {
        const number = s.layout[index] ?? 0;
        return { index, number, hit: called.has(number), latest: number === latest, rotate: `${((number * 37) % 29) - 14}deg` };
      }),
    );
  });

  readonly stepTitle = computed(() => {
    const k = this.step().callsMade;
    if (k === 0) return 'Your board at the start';
    if (k === this.start) return `Resumed after call ${k}`;
    return `Call ${k} of ${this.data.calls.length}`;
  });

  /** "<b>12</b> by Ann" / "<b>12</b>, auto-called for Ben". Trusted markup: names are escaped. */
  readonly callText = computed(() => {
    const call = this.step().call;
    if (!call) return this.start > 0 ? `${this.start} calls already made` : 'Before the first call';
    const who = escapeHtml(nameFor(this.data.players, call.byUserId, this.data.meId));
    return call.auto ? `<b>${call.number}</b>, auto-called for ${who}` : `<b>${call.number}</b> by ${who}`;
  });

  /** On the last frame: who got BINGO on it. */
  readonly endText = computed(() => {
    const ids = this.finisherIds;
    const teams = winningTeams(this.data.players, this.data.winnerUserIds);
    if (!ids.length) {
      // Won by default: the other team (or everyone else) left before anyone finished.
      if (teams.length === 1) return `The ${teamName(otherTeam(teams[0]))} team left, so ${teamName(teams[0])} wins.`;
      const last = this.data.winnerUserIds[0];
      if (last) return `${nameFor(this.data.players, last, this.data.meId, 'You')} ${last === this.data.meId ? 'were' : 'was'} the last player left.`;
      return `Nobody finished ${this.linesToWin === 6 ? 'six' : 'five'} lines.`;
    }
    const names = ids.map((id) => nameFor(this.data.players, id, this.data.meId, 'You'));
    names.sort((a, b) => Number(b === 'You') - Number(a === 'You'));
    const last = this.data.calls.at(-1);
    const on = last ? ` Last call: ${last.number}.` : '';
    if (teams.length === 1) return `${joinNames(names)} got BINGO for the ${teamName(teams[0])} team.${on}`;
    if (teams.length > 1) return `${joinNames(names)} got BINGO on the same call: a draw.${on}`;
    return ids.length > 1 ? `${joinNames(names)} got BINGO together.${on}` : `${names[0]} got BINGO.${on}`;
  });

  readonly boardLabel = computed(() => {
    const s = this.step();
    const marked = [...s.called].filter((n) => s.layout.includes(n)).sort((a, b) => a - b);
    const lines = `${s.lineCount} of ${this.linesToWin} lines`;
    return marked.length ? `Your board: ${lines}. Marked: ${marked.join(', ')}.` : `Your board: ${lines}. Nothing marked yet.`;
  });

  readonly announcement = computed(() => {
    const s = this.step();
    const parts = [this.stepTitle()];
    if (s.call) parts.push(this.callText().replace(/<\/?b>/g, ''));
    parts.push(`${s.lineCount} of ${this.linesToWin} lines`);
    if (s.newLines.length) parts.push(s.newLines.length > 1 ? `${s.newLines.length} lines done` : 'line done');
    if (this.isLast() && this.endText()) parts.push(this.endText());
    return parts.join('. ') + '.';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  go(index: number): void {
    this.index.set(Math.max(0, Math.min(this.lastIndex(), index)));
  }

  prev(): void {
    this.stop();
    this.go(this.index() - 1);
  }

  next(): void {
    this.stop();
    this.go(this.index() + 1);
  }

  seek(event: Event): void {
    this.stop();
    this.go(Number((event.target as HTMLInputElement).value));
  }

  togglePlay(): void {
    if (this.playing()) {
      this.stop();
      return;
    }
    if (this.isLast()) this.go(0);
    this.playing.set(true);
    this.timer = setInterval(() => {
      this.go(this.index() + 1);
      if (this.isLast()) this.stop();
    }, REPLAY_FRAME_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.playing.set(false);
  }

  /** Arrow keys step, Home and End jump; the scrubber handles its own keys. */
  onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT') return;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => this.prev(),
      ArrowRight: () => this.next(),
      Home: () => (this.stop(), this.go(0)),
      End: () => (this.stop(), this.go(this.lastIndex())),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    move();
  }
}

export function openHowItEnded(dialogs: AppDialog, data: HowItEndedData) {
  return dialogs.open<unknown, HowItEndedData>(HowItEndedComponent, { data });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
