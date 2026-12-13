import { ChangeDetectionStrategy, Component, DOCUMENT, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { PublicDaily } from '../../core/models';
import { DailyBoard, DailyScope, DailyService, dailyShareLine, outcomeLabel } from '../../core/daily';
import { copyText } from '../../core/invite';
import { ToastService } from '../../ui/toast.service';
import { IconComponent } from '../../ui/icon.component';

/** Rows of today's board shown under the result (your own row always shows). */
export const DAILY_RESULT_ROWS = 10;

/**
 * The end of a daily: your result and rank, today's board (All / Friends),
 * a share line for the clipboard, and practice for another go.
 */
@Component({
  selector: 'app-daily-results',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  styles: `
    .dres__you{font-size:var(--fs-lg,1.15rem);font-weight:800;margin:2px 0}
    .dres__tabs{display:flex;gap:6px;margin:10px 0}
    .dres__tabs button{flex:1;min-width:0}
    .dres__list{list-style:none;margin:0;padding:0;display:grid;gap:4px}
    .dres__list li{display:grid;grid-template-columns:2.2em minmax(0,1fr) auto;gap:8px;align-items:center;padding:6px 8px;border-radius:10px}
    .dres__list li.me{background:var(--surface-2,rgba(127,127,127,.12));font-weight:700}
    .dres__nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dres__acts{display:grid;gap:8px;margin-top:12px}
  `,
  template: `
    <section class="card js-daily-results" aria-labelledby="dres-h">
      <p class="eyebrow" id="dres-h">Daily #{{ daily().number }} · {{ daily().ranked ? 'Ranked' : 'Practice' }}</p>
      <p class="dres__you js-daily-you">{{ youLine() }}</p>
      <p class="sm muted js-daily-rank">{{ rankLine() }}</p>

      @if (!guest()) {
        <div class="dres__tabs" role="group" aria-label="Board">
          <button type="button" class="btn btn--sm js-scope-all" [class.btn--primary]="scope() === 'all'" [attr.aria-pressed]="scope() === 'all'" (click)="setScope('all')">All</button>
          <button type="button" class="btn btn--sm js-scope-friends" [class.btn--primary]="scope() === 'friends'" [attr.aria-pressed]="scope() === 'friends'" (click)="setScope('friends')">Friends</button>
        </div>
      }
      @if (board(); as b) {
        @if (rows().length) {
          <ol class="dres__list js-daily-board" [attr.aria-label]="'Today’s board, ' + b.scope">
            @for (r of rows(); track $index) {
              <li [class.me]="r.you">
                <span class="num">{{ r.rank ?? '–' }}</span>
                <span class="dres__nm">{{ r.displayName }}@if (r.you) { <span class="chip chip--you">You</span>}</span>
                <span class="num sm">{{ label(r.outcome, r.calls) }}</span>
              </li>
            }
          </ol>
        } @else {
          <p class="sm muted js-daily-empty">No ranked results yet today.</p>
        }
      } @else if (loadError()) {
        <p class="sm muted">The board isn't available right now.</p>
      }

      <div class="dres__acts">
        @if (daily().ranked) {
          <button type="button" class="btn btn--primary btn--block js-daily-share" (click)="share()"><svg icon="copy" />Copy result</button>
        }
        @if (!guest()) {
          <button type="button" class="btn btn--block js-daily-practice" (click)="practice.emit()"><svg icon="replay" />Practice today's daily</button>
        }
      </div>
    </section>
  `,
})
export class DailyResultsComponent implements OnInit {
  readonly daily = input.required<PublicDaily>();
  readonly won = input(false);
  /** Numbers called when the game ended. */
  readonly calls = input(0);
  readonly guest = input(false);
  readonly practice = output<void>();

  private readonly service = inject(DailyService);
  private readonly toasts = inject(ToastService);
  private readonly doc = inject(DOCUMENT);

  readonly scope = signal<DailyScope>('all');
  readonly board = signal<DailyBoard | null>(null);
  readonly loadError = signal(false);
  private readonly streak = signal(0);

  readonly youLine = computed(() => (this.won() ? `You won in ${this.calls()} calls` : 'A bot got there first'));

  readonly rankLine = computed(() => {
    const b = this.board();
    if (!this.daily().ranked) return this.guest() ? 'Guest games are practice: sign in to make the board.' : 'Practice: only your first game of the day counts.';
    if (!b) return '';
    const me = b.me;
    if (me?.rank) return `#${me.rank} of ${b.winners} ${b.winners === 1 ? 'winner' : 'winners'} today`;
    return `${b.winners} of ${b.players} won today`;
  });

  readonly rows = computed(() => {
    const b = this.board();
    if (!b) return [];
    const top = b.rows.slice(0, DAILY_RESULT_ROWS);
    return b.me && !top.some((r) => r.you) ? [...top, b.me] : top;
  });

  ngOnInit(): void {
    void this.load();
    if (this.daily().ranked) {
      this.service.status().then(
        (s) => this.streak.set(s.streak?.current ?? 0),
        () => undefined
      );
    }
  }

  label(outcome: Parameters<typeof outcomeLabel>[0], calls: number | null): string {
    return outcomeLabel(outcome, calls);
  }

  setScope(scope: DailyScope): void {
    if (scope === this.scope()) return;
    this.scope.set(scope);
    void this.load();
  }

  async load(): Promise<void> {
    try {
      this.board.set(await this.service.board(this.daily().day, this.scope()));
      this.loadError.set(false);
    } catch {
      this.loadError.set(true);
    }
  }

  shareLine(): string {
    return dailyShareLine(this.daily().number, this.won() ? 'won' : 'lost', this.calls(), this.streak());
  }

  async share(): Promise<void> {
    const ok = await copyText(this.shareLine(), this.doc.defaultView?.navigator ?? {}, this.doc);
    this.toasts.show(ok ? 'Result copied' : "Couldn't copy. Try again.");
  }
}
