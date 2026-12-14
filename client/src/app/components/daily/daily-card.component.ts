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
    /* One fact per fixed-height row: when the status loads (or a font swaps in) the
       text changes but no fact moves. Wrapped facts used to jump a whole line sideways,
       and that one frame was the lobby's whole layout-shift score. */
    .daily__facts{display:grid;grid-template-rows:repeat(3,1.5em);row-gap:2px;margin:6px 0 12px;font-size:var(--fs-sm);line-height:1.5;color:var(--ink-2)}
    .daily__facts>span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .daily__next{grid-row:3}
    .daily__facts b{color:var(--ink)}
    .daily__status{font-weight:700}
  `,
  template: `
    <!-- One shape from the first paint: the status fills in, nothing below moves. -->
    <section class="card lobby__wide lobby__daily js-daily" aria-labelledby="daily-h" [attr.aria-busy]="status() || loadError() ? null : 'true'">
      <div class="daily__top">
        <h2 class="card__title" id="daily-h">Daily challenge</h2>
        <span class="chip js-daily-number">#{{ status()?.number ?? '–' }}</span>
      </div>
      @if (loadError() && !status()) {
        <p class="card__sub field__hint">The daily isn't available right now.</p>
      } @else {
        <p class="card__sub">Same bots, same boards for everyone today. Win in the fewest calls.</p>
      }
      <div class="daily__facts">
        <span>Status: <b class="daily__status js-daily-status">{{ status() ? statusLabel() : '…' }}</b></span>
        @if (status()?.streak; as k) {
          <span class="js-daily-streak">Streak <b>🔥{{ k.current }}</b> · best {{ k.best }}</span>
        } @else if (!status()) {
          <span>Streak <b>…</b></span>
        }
        <span class="daily__next">Next in <b class="num js-daily-countdown">{{ status() ? countdown() : '…' }}</b></span>
      </div>
      <button type="button" class="btn btn--block js-daily-play" [class.btn--primary]="status()?.canRank ?? true" [busy]="busy()"
              [disabled]="disabled() || !status()" (click)="play()">
        <svg icon="bolt" />{{ status()?.canRank === false ? "Practice today's daily" : "Play today's daily" }}
      </button>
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
    if (this.busy() || this.disabled() || !this.status()) return;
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
