import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { GameTransport } from '../../core/game-transport';
import { turnRemainingMs } from '../../core/socket-utils';
import { ButtonComponent } from '../../ui/button.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { Lang } from '../../i18n/types';
import { translate, translatePlural } from '../../i18n/translate';

/** The server's countdown length (server AUTO_START_MS): a full ring. */
const FULL_COUNTDOWN_MS = 5_000;
/** Longest countdown we believe; a far-off deadline (bad clock) is clamped to this. */
const MAX_COUNTDOWN_MS = 30_000;

/** Whole seconds to show for `ms` left: rounded up, never below 1 while it runs. */
export function countdownSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

/** Read once when the countdown appears, so a screen reader hears it a single time. */
export function countdownAnnouncement(seconds: number, isHost: boolean, lang: Lang = 'en'): string {
  const base = translatePlural(lang, 'as.announce', seconds);
  return isHost ? `${base} ${translate(lang, 'as.hostHint')}` : base;
}

/**
 * The "everyone is ready" countdown on the setup screen. The server owns the
 * timer and sends the deadline (`autoStartAt`, server clock); this shows the
 * seconds left with a draining ring. The host gets "Start now" (the normal
 * start) and "Wait" (no auto-start this round; they start by hand).
 */
@Component({
  selector: 'app-auto-start',
  imports: [TPipe, ButtonComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="as js-auto-start" [class.as--host]="isHost()">
      <div class="as__ring" aria-hidden="true">
        <svg viewBox="0 0 52 52" class="as__svg">
          <circle class="as__track" cx="26" cy="26" r="22" pathLength="100" />
          @for (k of [at()]; track k) {
            <circle class="as__fill" cx="26" cy="26" r="22" pathLength="100"
                    [style.--from]="startFraction()" [style.animation-duration.ms]="startLeftMs()" />
          }
        </svg>
        @for (n of [seconds()]; track n) {<span class="as__n js-auto-start-n">{{ n }}</span>}
      </div>
      @if (isHost()) {
        <button type="button" class="btn btn--primary as__now js-start-now" [busy]="busy()" (click)="startNow.emit()">
          <svg icon="arrow" />{{ 'as.startNow' | t }}
        </button>
        <button type="button" class="btn as__wait js-wait" [busy]="holding()" (click)="hold()">{{ 'as.wait' | t }}</button>
      } @else {
        <p class="as__text" aria-hidden="true">
          <b class="js-auto-start-text">{{ 'as.startingIn' | t: { n: seconds() } }}</b>
          <span class="sm muted">{{ 'room.everyoneReady' | t }}</span>
        </p>
      }
      <p class="vh js-auto-start-live" role="status" aria-live="polite">{{ announcement() }}</p>
    </div>`,
  styles: `
    :host{display:block;flex:1 1 auto;min-width:0}
    .as{display:flex;align-items:center;gap:var(--s-3);min-height:52px}
    .as__ring{position:relative;flex:none;width:52px;height:52px;display:grid;place-items:center}
    .as__svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}
    .as__track,.as__fill{fill:none;stroke-width:5}
    .as__track{stroke:var(--inset);fill:var(--paper)}
    .as__fill{stroke:var(--green);stroke-linecap:round;stroke-dasharray:100;
      animation-name:as-drain;animation-timing-function:linear;animation-fill-mode:both}
    .as__n{position:relative;font:700 28px/1 var(--font-display);color:var(--ink);font-variant-numeric:tabular-nums;
      animation:as-pop var(--dur-3,320ms) var(--ease-out,ease-out) both}
    /* Tighter padding than a plain .btn: ring + Start now + Wait fit one row on a 320 px phone. */
    .as__now{flex:1 1 auto;min-width:0;padding:0 var(--s-3)}
    .as__wait{flex:none;padding:0 var(--s-4)}
    @media (max-width:359px){.as{gap:var(--s-2)}.as__wait{padding:0 var(--s-3)}}
    .as__text{display:flex;flex-direction:column;gap:2px;margin:0;min-width:0}
    .as__text b{font:700 var(--fs-lg)/1.2 var(--font-display)}
    @keyframes as-drain{from{stroke-dashoffset:calc(100 - var(--from,1) * 100)}to{stroke-dashoffset:100}}
    @keyframes as-pop{from{transform:scale(.55);opacity:0}60%{transform:scale(1.12);opacity:1}to{transform:scale(1)}}
    @media (prefers-reduced-motion:reduce){
      .as__fill{animation:none;stroke-dashoffset:0}
      .as__n{animation:none}
    }
  `,
})
export class AutoStartComponent {
  readonly roomCode = input.required<string>();
  /** Deadline, server clock (epoch ms). */
  readonly at = input.required<number>();
  readonly isHost = input(false);
  /** The host's own start is in flight. */
  readonly busy = input(false);
  /** Host pressed "Start now": run the normal start. */
  readonly startNow = output<void>();

  private readonly socket = inject(GameTransport);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);

  private readonly now = signal(Date.now());
  /** Local-clock deadline, worked out once per server deadline. */
  private readonly deadline = signal(Date.now());
  /** Ring animation start: share of the time left and how long it runs. */
  readonly startLeftMs = signal(0);
  readonly startFraction = signal(1);
  readonly holding = signal(false);
  readonly announcement = signal('');

  readonly seconds = computed(() => countdownSeconds(this.deadline() - this.now()));

  private timer: ReturnType<typeof setInterval> | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const at = this.at();
      const offset = this.socket.clockOffset();
      untracked(() => {
        const now = Date.now();
        const left = turnRemainingMs(at, now, offset, MAX_COUNTDOWN_MS);
        this.now.set(now);
        this.deadline.set(now + left);
        // The ring drains from where it is now; a new deadline redraws it full.
        this.startLeftMs.set(left);
        this.startFraction.set(Math.min(1, left / FULL_COUNTDOWN_MS));
      });
    });
    this.timer = setInterval(() => this.now.set(Date.now()), 200);
    // An empty live region first, filled a moment later: read out once.
    this.announceTimer = setTimeout(() => this.announcement.set(countdownAnnouncement(this.seconds(), this.isHost(), this.i18n.lang())), 100);
    inject(DestroyRef).onDestroy(() => {
      if (this.timer) clearInterval(this.timer);
      if (this.announceTimer) clearTimeout(this.announceTimer);
    });
  }

  async hold(): Promise<void> {
    if (this.holding()) return;
    this.holding.set(true);
    const ack = await this.socket.holdAutoStart(this.roomCode());
    this.holding.set(false);
    if (!ack.ok) this.toasts.error(this.i18n.tr(ack.error ?? 'Could not hold the countdown.'));
  }
}
