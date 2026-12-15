import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { SocketService } from '../../core/socket.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { ToastService } from '../../ui/toast.service';
import {
  GameNight,
  GameNightAnswer,
  GameNightService,
  rsvpLabel,
  countsLine,
  nightCountdown,
  nightErrorMessage,
  toGameNightEvent,
  whenLabel,
} from '../../core/gamenight';
import { ButtonComponent } from '../../ui/button.component';
import { I18nService } from '../../i18n/i18n.service';
import { IconComponent } from '../../ui/icon.component';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

/** Rows shown before "show all". Every row has one fixed height, so the card's height is known before its data arrives. */
export const NIGHT_ROWS_SHOWN = 3;
const ROWS_KEY = 'bingo-gamenight-rows';

function readRows(): number {
  try {
    const n = Number(localStorage.getItem(ROWS_KEY));
    return Number.isInteger(n) && n >= 0 && n <= NIGHT_ROWS_SHOWN ? n : 0;
  } catch {
    return 0;
  }
}

function writeRows(n: number): void {
  try {
    localStorage.setItem(ROWS_KEY, String(n));
  } catch {
    // Private mode: the card just reserves the empty height next time.
  }
}

/**
 * Lobby card "Game nights": the nights you host or are invited to, your
 * answer (Yes / Maybe / No) and, near the start, a countdown. The host gets
 * "Open the room" from the start time. Layout: the frame is there from the
 * first paint; its body reserves the height of the rows seen last time (every
 * row is one fixed height), so the data arriving moves nothing.
 */
@Component({
  selector: 'app-gamenight-card',
  imports: [TPipe, TrPipe, IconComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  styles: `
    .gn__top{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .gn__top .btn{flex:none}
    /* Reserved from the first paint: the rows seen last time, or one short line when there were none. */
    .gn__body{display:grid;align-content:start;gap:8px;margin:10px 0 0;min-height:max(56px, calc(var(--gn-rows, 0) * 136px - 8px))}
    .gn__empty{margin:0;font-size:var(--fs-sm);color:var(--ink-2)}
    .gn__row{display:grid;grid-template-rows:1.5em 1.5em 40px;row-gap:6px;box-sizing:border-box;height:128px;padding:10px 12px;border:var(--bw-line) solid var(--line);border-radius:14px;background:var(--inset);overflow:hidden}
    .gn__row--ended{opacity:.7}
    .gn__line{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0;white-space:nowrap;overflow:hidden}
    .gn__name{font-weight:700;overflow:hidden;text-overflow:ellipsis}
    .gn__when{font-size:var(--fs-sm);color:var(--ink-2);overflow:hidden;text-overflow:ellipsis}
    .gn__cd{flex:none;font-weight:700;color:var(--ink)}
    .gn__acts{display:flex;gap:8px;align-items:stretch;min-width:0}
    .gn__acts .seg{flex:1;min-width:0}
    .gn__acts .seg button{height:32px;padding:0 4px}
    .gn__acts .btn{flex:none}
    .gn__more{margin-top:8px}
  `,
  template: `
    <section class="card lobby__wide lobby__nights js-gn-card" aria-labelledby="gn-h" [attr.aria-busy]="loaded() ? null : 'true'" [style.--gn-rows]="reserved()">
      <div class="gn__top">
        <h2 class="card__title" id="gn-h">{{ 'gn.title' | t }}</h2>
        <button type="button" class="btn btn--sm js-gn-schedule" (click)="schedule()"><svg icon="plus" />{{ 'gn.schedule' | t }}</button>
      </div>
      <div class="gn__body js-gn-list" [attr.role]="shown().length ? 'list' : null">
        @if (loadError() && !loaded()) {
          <p class="gn__empty">{{ 'gn.unavailable' | t }}</p>
        } @else if (loaded() && !rows().length) {
          <p class="gn__empty js-gn-empty">{{ 'gn.empty' | t }}</p>
        }
        @for (n of shown(); track n.id) {
          <div role="listitem" class="gn__row js-gn-row" [class.gn__row--ended]="n.status === 'cancelled' || n.status === 'missed'" [attr.data-night]="n.id">
            <div class="gn__line">
              <span class="gn__name js-gn-name">{{ nameOf(n) }}</span>
              <span class="gn__cd num js-gn-countdown">{{ countdownOf(n) }}</span>
            </div>
            <div class="gn__line">
              <span class="gn__when js-gn-when">{{ whenOf(n) }}</span>
            </div>
            <div class="gn__acts">
              @if (n.status === 'scheduled' && n.canOpen) {
                <button type="button" class="btn btn--primary btn--sm js-gn-open" [busy]="openingId() === n.id" [disabled]="disabled() || !!openingId()" (click)="open(n)"><svg icon="door" />{{ 'gn.openRoom' | t }}</button>
              } @else if (n.status === 'scheduled' && n.canAnswer && !n.isHost) {
                <div class="seg" role="group" [attr.aria-label]="'gn.answerFor' | t: { name: nameOf(n) }">
                  @for (a of answers; track a) {
                    <button type="button" class="js-gn-rsvp" [attr.data-answer]="a" [attr.aria-pressed]="n.you === a" [disabled]="busyId() === n.id" (click)="answer(n, a)">{{ label(a) }}</button>
                  }
                </div>
              } @else if (n.status === 'open' && n.roomCode && n.you !== 'no') {
                <button type="button" class="btn btn--primary btn--sm js-gn-join" [disabled]="disabled() || !!openingId()" (click)="join(n)"><svg icon="arrow" />{{ 'gn.joinCode' | t: { code: n.roomCode } }}</button>
              } @else {
                <span class="gn__when js-gn-state" style="align-self:center;flex:1">{{ stateOf(n) }}</span>
              }
              <button type="button" class="btn btn--sm js-gn-details" (click)="details(n)">{{ 'gn.details' | t }}</button>
            </div>
          </div>
        }
      </div>
      @if (hiddenCount() > 0 || expanded()) {
        <button type="button" class="btn btn--sm btn--block gn__more js-gn-more" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
          {{ expanded() ? ('gn.showFewer' | t) : ('gn.showAll' | t: { n: rows().length }) }}
        </button>
      }
      @if (error()) {
        <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ error() | tr }}</p>
      }
    </section>
  `,
})
export class GameNightCardComponent implements OnInit {
  /** In another room already: the server would refuse opening a new one. */
  readonly disabled = input(false);

  private readonly service = inject(GameNightService);
  private readonly socket = inject(SocketService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(AppDialog);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly i18n = inject(I18nService);

  protected readonly answers: GameNightAnswer[] = ['yes', 'maybe', 'no'];
  protected readonly rows = signal<GameNight[]>([]);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly busyId = signal<string | null>(null);
  protected readonly openingId = signal<string | null>(null);
  protected readonly expanded = signal(false);
  /** Rows reserved before the data arrives: what the last visit showed. */
  protected readonly reserved = signal(readRows());
  /** Local clock minus server clock: countdowns ignore a wrong phone clock. */
  private skew = 0;
  private readonly now = signal(Date.now());

  protected readonly shown = computed(() => (this.expanded() ? this.rows() : this.rows().slice(0, NIGHT_ROWS_SHOWN)));
  protected readonly hiddenCount = computed(() => Math.max(0, this.rows().length - NIGHT_ROWS_SHOWN));

  constructor() {
    // A night changed (invited, edited, cancelled, answered, reminder, start, opened): show what it says, fetch the new state.
    effect(() => {
      const event = toGameNightEvent(this.socket.gameNightEvent());
      if (!event) return;
      untracked(() => {
        if (event.message) this.toast.show(this.i18n.tr(event.message), { kind: event.kind === 'cancelled' || event.kind === 'missed' ? 'warn' : 'info' });
        void this.load();
      });
    });
    // Back online (or first connected): what changed while away.
    let wasConnected = false;
    effect(() => {
      const up = this.socket.connected();
      untracked(() => {
        if (up && !wasConnected && this.loaded()) void this.load();
        wasConnected = up;
      });
    });
  }

  ngOnInit(): void {
    void this.load();
    // Drives the countdowns, and the host's button once the start time passes.
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      const { nights, serverNow } = await this.service.list();
      this.skew = Date.now() - serverNow;
      this.now.set(Date.now());
      this.rows.set(nights);
      this.loaded.set(true);
      this.loadError.set(false);
      const shownRows = Math.min(nights.length, NIGHT_ROWS_SHOWN);
      writeRows(shownRows);
    } catch {
      this.loadError.set(true);
    }
  }

  protected nameOf(n: GameNight): string {
    return n.title || (n.isHost ? this.i18n.t('gn.yours') : this.i18n.t('gn.hostsNight', { name: n.hostName }));
  }

  protected label(a: GameNightAnswer): string {
    return rsvpLabel(a, this.i18n.lang());
  }

  protected whenOf(n: GameNight): string {
    return whenLabel(n.startsAt, this.i18n.lang());
  }

  protected countdownOf(n: GameNight): string {
    if (n.status !== 'scheduled') return '';
    return nightCountdown(n.startsAt - (this.now() - this.skew), this.i18n.lang());
  }

  protected stateOf(n: GameNight): string {
    switch (n.status) {
      case 'cancelled':
        return this.i18n.t('gn.cancelled');
      case 'missed':
        return this.i18n.t('gn.missed');
      case 'open':
        return this.i18n.t('gn.roomOpen');
      default:
        return n.isHost
          ? countsLine(n.counts, this.i18n.lang())
          : n.you && n.you !== 'pending'
            ? this.i18n.t('gn.youSaid', { answer: rsvpLabel(n.you, this.i18n.lang()) })
            : this.i18n.t('gn.startingSoon');
    }
  }

  protected async answer(n: GameNight, answer: GameNightAnswer): Promise<void> {
    if (this.busyId()) return;
    this.busyId.set(n.id);
    this.error.set(null);
    try {
      const saved = await this.service.rsvp(n.id, answer);
      this.rows.update((list) => list.map((x) => (x.id === saved.id ? saved : x)));
    } catch (err) {
      this.error.set(nightErrorMessage(err, "Couldn't save your answer."));
      void this.load();
    } finally {
      this.busyId.set(null);
    }
  }

  protected async schedule(): Promise<void> {
    const { GameNightScheduleComponent } = await import('./gamenight-schedule.component');
    const ref = this.dialogs.open<GameNight>(GameNightScheduleComponent, { data: {} });
    ref.closed.subscribe((saved) => {
      if (!saved) return;
      this.toast.show(this.i18n.t('gn.scheduled'), { kind: 'success', detail: this.i18n.t('gn.scheduledSub') });
      void this.load();
    });
  }

  protected async details(n: GameNight): Promise<void> {
    const { GameNightDetailComponent } = await import('./gamenight-detail.component');
    const ref = this.dialogs.open<'refresh' | 'edit' | 'open' | 'join'>(GameNightDetailComponent, { data: { night: n } });
    ref.closed.subscribe((result) => {
      if (result === 'edit') void this.edit(n);
      else if (result === 'open') void this.open(n);
      else if (result === 'join') void this.join(n);
      else if (result === 'refresh') void this.load();
    });
  }

  private async edit(n: GameNight): Promise<void> {
    const { GameNightScheduleComponent } = await import('./gamenight-schedule.component');
    const ref = this.dialogs.open<GameNight>(GameNightScheduleComponent, { data: { night: n } });
    ref.closed.subscribe((saved) => {
      if (!saved) return;
      this.toast.show(this.i18n.t('gn.updated'), { kind: 'success', detail: this.i18n.t('gn.updatedSub') });
      void this.load();
    });
  }

  protected async open(n: GameNight): Promise<void> {
    if (this.openingId() || this.disabled()) return;
    this.openingId.set(n.id);
    this.error.set(null);
    let ack;
    try {
      ack = await this.socket.openGameNight(n.id);
    } finally {
      this.openingId.set(null);
    }
    if (!ack.ok) {
      this.error.set(ack.error ?? "Couldn't open the room.");
      void this.load();
      return;
    }
    void this.router.navigate(['/room', ack['roomCode']]);
  }

  protected async join(n: GameNight): Promise<void> {
    if (!n.roomCode || this.openingId() || this.disabled()) return;
    this.openingId.set(n.id);
    this.error.set(null);
    let ack;
    try {
      ack = await this.socket.joinParty(n.roomCode);
    } finally {
      this.openingId.set(null);
    }
    if (!ack.ok) {
      this.error.set(ack.error ?? "Couldn't join that room.");
      return;
    }
    void this.router.navigate(['/room', n.roomCode]);
  }
}
