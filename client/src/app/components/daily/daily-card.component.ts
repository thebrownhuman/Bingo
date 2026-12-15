import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SocketService } from '../../core/socket.service';
import { DailyService, DailyStatus, countdownLabel, outcomeLabel } from '../../core/daily';
import { IconComponent } from '../../ui/icon.component';
import { ButtonComponent } from '../../ui/button.component';
import { TPipe, TrPipe } from '../../i18n/t.pipe';
import { I18nService } from '../../i18n/i18n.service';

/**
 * Lobby card for the daily challenge: today's number, your status, your
 * streak and a countdown to the next one. Play starts today's daily in a
 * room of its own; after your ranked attempt it offers practice instead.
 */
@Component({
  selector: 'app-daily-card',
  imports: [TPipe, TrPipe, IconComponent, ButtonComponent],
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
        <h2 class="card__title" id="daily-h">{{ 'daily.title' | t }}</h2>
        <span class="chip js-daily-number">#{{ status()?.number ?? '–' }}</span>
      </div>
      @if (loadError() && !status()) {
        <p class="card__sub field__hint">{{ 'daily.unavailable' | t }}</p>
      } @else {
        <p class="card__sub">{{ 'daily.sub' | t }}</p>
      }
      <div class="daily__facts">
        <span>{{ 'daily.status' | t }} <b class="daily__status js-daily-status">{{ status() ? statusLabel() : '…' }}</b></span>
        @if (status()?.streak; as k) {
          <span class="js-daily-streak">{{ 'daily.streak' | t }} <b>🔥{{ k.current }}</b> · {{ 'daily.best' | t: { n: k.best } }}</span>
        } @else if (!status()) {
          <span>{{ 'daily.streak' | t }} <b>…</b></span>
        }
        <span class="daily__next">{{ 'daily.nextIn' | t }} <b class="num js-daily-countdown">{{ status() ? countdown() : '…' }}</b></span>
      </div>
      <button type="button" class="btn btn--block js-daily-play" [class.btn--primary]="status()?.canRank ?? true" [busy]="busy()"
              [disabled]="disabled() || !status()" (click)="play()">
        <svg icon="bolt" />{{ (status()?.canRank === false ? 'daily.practice' : 'daily.play') | t }}
      </button>
      @if (error()) {
        <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ error() | tr }}</p>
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
  private readonly i18n = inject(I18nService);

  readonly status = signal<DailyStatus | null>(null);
  readonly loadError = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Local clock minus server clock, so the countdown ignores a wrong phone clock. */
  private skew = 0;
  private readonly now = signal(Date.now());

  readonly statusLabel = computed(() => {
    const you = this.status()?.you;
    const lang = this.i18n.lang();
    if (!you) return this.i18n.t('daily.statusPlay');
    if (you.outcome === 'playing') return outcomeLabel('playing', null, lang);
    const rank = you.rank ? ` (#${you.rank})` : '';
    return this.i18n.t('daily.done', { result: outcomeLabel(you.outcome, you.calls, lang), rank });
  });

  readonly countdown = computed(() => {
    const s = this.status();
    return s ? countdownLabel(s.nextAt - (this.now() - this.skew), this.i18n.lang()) : '';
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
