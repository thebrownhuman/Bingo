import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SocketService } from '../../core/socket.service';
import { DailyService, DailyStatus, countdownLabel, outcomeLabel } from '../../core/daily';
import { IconComponent } from '../../ui/icon.component';
import { ButtonComponent } from '../../ui/button.component';

/**
 * Lobby card for the daily challenge: today's number, your status, your
 * streak and a countdown to the next one. Play starts today's daily in a
 * room of its own; after your ranked attempt it offers practice instead.
 */
@Component({
  selector: 'app-daily-card',
  imports: [IconComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  styles: `
    .daily__top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .daily__facts{display:flex;flex-wrap:wrap;gap:6px 14px;margin:6px 0 12px;font-size:var(--fs-sm);color:var(--ink-2)}
    .daily__facts b{color:var(--ink)}
    .daily__status{font-weight:700}
  `,
  template: `
    <section class="card lobby__wide lobby__daily js-daily" aria-labelledby="daily-h">
      <div class="daily__top">
        <h2 class="card__title" id="daily-h">Daily challenge</h2>
        @if (status(); as s) {<span class="chip js-daily-number">#{{ s.number }}</span>}
      </div>
      @if (status(); as s) {
        <p class="card__sub">Same bots, same boards for everyone today. Win in the fewest calls.</p>
        <div class="daily__facts">
          <span>Status: <b class="daily__status js-daily-status">{{ statusLabel() }}</b></span>
          @if (s.streak) {<span class="js-daily-streak">Streak <b>🔥{{ s.streak.current }}</b> · best {{ s.streak.best }}</span>}
          <span>Next in <b class="num js-daily-countdown">{{ countdown() }}</b></span>
        </div>
        <button type="button" class="btn btn--block js-daily-play" [class.btn--primary]="s.canRank" [busy]="busy()"
                [disabled]="disabled()" (click)="play()">
          <svg icon="bolt" />{{ s.canRank ? "Play today's daily" : "Practice today's daily" }}
        </button>
      } @else if (loadError()) {
        <p class="field__hint">The daily isn't available right now.</p>
      } @else {
        <p class="card__sub" aria-busy="true">Loading today's daily…</p>
      }
      @if (error()) {
        <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ error() }}</p>
      }
    </section>
  `,
})
export class DailyCardComponent implements OnInit {
  /** In another room already: the server would refuse a new one. */
  readonly disabled = input(false);

  private readonly daily = inject(DailyService);
  private readonly socket = inject(SocketService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly status = signal<DailyStatus | null>(null);
  readonly loadError = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Local clock minus server clock, so the countdown ignores a wrong phone clock. */
  private skew = 0;
  private readonly now = signal(Date.now());

  readonly statusLabel = computed(() => {
    const you = this.status()?.you;
    if (!you) return 'Play';
    if (you.outcome === 'playing') return 'Playing';
    const rank = you.rank ? ` (#${you.rank})` : '';
    return `Done: ${outcomeLabel(you.outcome, you.calls)}${rank}`;
  });

  readonly countdown = computed(() => {
    const s = this.status();
    return s ? countdownLabel(s.nextAt - (this.now() - this.skew)) : '';
  });

  ngOnInit(): void {
    void this.load();
    const timer = setInterval(() => {
      this.now.set(Date.now());
      const s = this.status();
      // A new day: fetch the new daily.
      if (s && Date.now() - this.skew >= s.nextAt + 1000) void this.load();
    }, 1000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      const s = await this.daily.status();
      this.skew = Date.now() - s.serverNow;
      this.now.set(Date.now());
      this.status.set(s);
      this.loadError.set(false);
    } catch {
      this.loadError.set(true);
    }
  }

  async play(): Promise<void> {
    if (this.busy() || this.disabled()) return;
    this.busy.set(true);
    this.error.set(null);
    let ack;
    try {
      ack = await this.socket.startDaily();
    } finally {
      this.busy.set(false);
    }
    if (!ack.ok) {
      this.error.set(ack.error ?? "Could not start today's daily.");
      return;
    }
    void this.router.navigate(['/room', ack['roomCode']]);
  }
}
