import { ChangeDetectionStrategy, Component, computed, inject, input, ViewEncapsulation } from '@angular/core';
import { PublicPlayer } from '../../core/models';
import { presenceOf } from '../../core/game-rules';
import { AvatarBadge, AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { botTag } from '../shared/bots';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

/** Under this many seconds your own turn turns red and the timer pulses (DESIGN 6). */
export const HURRY_SECONDS = 6;
/** A Speed turn is 10 s long: only its last 3 seconds (3, 2, 1) stand out. */
export const SPEED_HURRY_SECONDS = 4;

export type TurnKind = 'you' | 'hurry' | 'pending' | 'them' | 'drop' | 'auto' | 'paused';

/**
 * Turn panel: whose turn it is, the countdown, and the special cases from the
 * server contract (away player auto-called, dropped player still on the
 * clock, game paused). The visible text can change every second (the timer),
 * so screen readers get a separate polite line that changes only with the turn.
 */
@Component({
  selector: 'app-turn-banner',
  imports: [TPipe, AvatarComponent, IconComponent],
  host: { style: 'display:contents' },
  template: `
    <section class="turn turn--{{ cssKind() }}" [class.turn--speed]="speed()" [class.turn--last]="lastSeconds()" [attr.aria-label]="'turn.label' | t">
      @if (showAvatar() && player(); as p) {
        <app-avatar [name]="p.displayName" [seat]="seat()" [avatar]="p.avatar" [away]="kind() === 'auto'" [badges]="avatarBadges()" />
      }
      <div class="turn__t">
        <p class="turn__h">{{ heading() }}</p>
        <p class="turn__s">{{ sub() }}</p>
      </div>
      @switch (kind()) {
        @case ('paused') {
          <span class="pausebadge" aria-hidden="true"><svg icon="pause" /></span>
        }
        @case ('auto') {
          <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        }
        @default {
          @if (seconds() !== null) {
            <div class="timer" [style.--p]="fraction()" role="timer" [attr.aria-label]="'turn.secLeft' | t: { n: seconds() }">
              <span aria-hidden="true">{{ seconds() }}</span>
            </div>
          }
        }
      }
    </section>
    <p class="vh" role="status" aria-live="polite">{{ announcement() }}</p>
  `,
  // Compact on phones so the board keeps the room; full size in the desktop side column.
  encapsulation: ViewEncapsulation.None,
  styles: `
    .game .turn{height:64px;gap:8px;padding:4px 8px 4px 12px;border-radius:16px}
    .game .turn .avatar{--size:32px}
    .game .turn__h{font-size:19px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .game .turn__s{font-size:var(--fs-xs);line-height:1.2;margin-top:1px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
    .game .timer,.game .pausebadge{width:44px;height:44px}
    .game .timer::before{inset:5px}
    .game .timer span{font-size:17px}
    /* Short phones: a smaller heading, but the line under it keeps its two lines ("X lost connection…"). */
    @media (max-height:600px){.game .turn{height:56px;padding-block:2px}.game .turn__h{font-size:17px}}
    /* Speed: the last 3 seconds of anyone's turn grow, turn red and beat (see the Speed badge). */
    .turn--speed.turn--last .timer{--ring:var(--red);--track:var(--line);--face:var(--paper);--tink:var(--red-text);box-shadow:0 0 0 3px var(--red);animation:t-pulse .5s var(--ease-out) infinite}
    .turn--speed.turn--last.turn--hurry .timer{--ring:#FFFFFF;--track:rgba(255,255,255,.3);--face:var(--red);--tink:#FFFFFF;box-shadow:0 0 0 3px #FFFFFF}
    .game[data-fx=off] .turn--speed.turn--last .timer,.game:not([data-fx=full]) .turn--speed.turn--last .timer{animation:none}
    @media (prefers-reduced-motion:reduce){.turn--speed.turn--last .timer{animation:none!important}}
    @media (min-height:561px){@container app (min-width:880px){
      .game .turn{height:auto;flex-direction:column;align-items:flex-start;padding:16px}
      .game .turn .avatar{--size:40px}
      .game .turn__h{font-size:30px;white-space:normal}
      .game .turn__s{font-size:var(--fs-sm);display:block}
      .game .timer{width:72px;height:72px}
      .game .timer::before{inset:6px}
      .game .timer span{font-size:26px}
      .game .pausebadge{width:56px;height:56px}
    }}
    @media (min-height:561px) and (max-height:800px){@container app (min-width:880px){.game .turn{padding:12px}}}
    /* Wide but short windows: one row, like on phones, so the side column fits. */
    @media (min-height:561px) and (max-height:650px){@container app (min-width:880px){
      .game .turn{flex-direction:row;align-items:center;padding:10px 10px 10px 12px}
      .game .turn .avatar{--size:32px}
      .game .turn__h{font-size:22px}
      .game .turn__s{font-size:var(--fs-xs)}
      .game .timer,.game .pausebadge{width:52px;height:52px}
      .game .timer span{font-size:20px}
    }}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TurnBannerComponent {
  private readonly i18n = inject(I18nService);
  readonly isMyTurn = input(false);
  /** The player whose turn it is (null before the first turn, or when paused). */
  readonly player = input<PublicPlayer | null>(null);
  /** Their seat (join order), for the avatar colour. */
  readonly seat = input(0);
  /** Seconds left on the turn timer, or null when there is no running turn. */
  readonly secondsLeft = input<number | null>(null);
  /** Full turn length the timer is measured against (server turn timeout). */
  readonly totalSeconds = input(30);
  /** No connected player: the server stopped the clock. */
  readonly paused = input(false);
  /** The number you just tapped, while the server has not confirmed it yet. */
  readonly pendingNumber = input<number | null>(null);
  /** You are offline yourself: their call shows up once you are back. */
  readonly offline = input(false);
  /** A Speed room: 10 s turns, and only the last 3 seconds hurry you. */
  readonly speed = input(false);

  readonly seconds = computed(() => {
    const s = this.secondsLeft();
    return s === null ? null : Math.max(0, Math.ceil(s));
  });

  /** Remaining share of the turn, 0..1, for the timer ring. */
  readonly fraction = computed(() => {
    const s = this.secondsLeft();
    if (s === null) return 1;
    return Math.min(1, Math.max(0, s / Math.max(1, this.totalSeconds())));
  });

  /** Speed room, the last 3 seconds of whoever's turn it is: the clock stands out for everyone. */
  readonly lastSeconds = computed(() => {
    const s = this.seconds();
    return this.speed() && s !== null && s > 0 && s < SPEED_HURRY_SECONDS && !this.paused();
  });

  readonly kind = computed<TurnKind>(() => {
    if (this.paused()) return 'paused';
    if (this.isMyTurn()) {
      if (this.pendingNumber() !== null) return 'pending';
      const s = this.seconds();
      return s !== null && s < (this.speed() ? SPEED_HURRY_SECONDS : HURRY_SECONDS) ? 'hurry' : 'you';
    }
    const p = this.player();
    if (p) {
      const presence = presenceOf(p);
      if (presence === 'away') return 'auto';
      if (presence === 'dropped') return 'drop';
    }
    return 'them';
  });

  /** CSS has no separate look for pending/drop: they reuse you/them. */
  readonly cssKind = computed(() => {
    const k = this.kind();
    return k === 'pending' ? 'you' : k === 'drop' ? 'them' : k;
  });

  readonly showAvatar = computed(() => ['them', 'drop', 'auto'].includes(this.kind()));

  readonly avatarBadges = computed<AvatarBadge[]>(() => {
    const k = this.kind();
    return k === 'auto' ? ['away'] : k === 'drop' ? ['recon'] : [];
  });

  private readonly name = computed(() => this.player()?.displayName ?? this.i18n.t('turn.someone'));

  readonly heading = computed(() => {
    const t = (key: Parameters<I18nService['t']>[0], params?: Parameters<I18nService['t']>[1]) => this.i18n.t(key, params);
    switch (this.kind()) {
      case 'paused':
        return t('turn.paused');
      case 'pending':
        return t('turn.calling', { n: this.pendingNumber() });
      case 'you':
      case 'hurry':
        return t('turn.your');
      case 'auto':
        return t('turn.away', { name: this.name() });
      default:
        return this.player() ? t('turn.theirs', { name: this.name() }) : t('turn.waiting');
    }
  });

  readonly sub = computed(() => {
    const t = (key: Parameters<I18nService['t']>[0], params?: Parameters<I18nService['t']>[1]) => this.i18n.t(key, params);
    switch (this.kind()) {
      case 'paused':
        return t('turn.pausedSub');
      case 'pending':
        return t('turn.pendingSub');
      case 'hurry':
        return this.i18n.tn('turn.hurry', this.seconds() ?? 0);
      case 'you':
        return t('turn.you');
      case 'auto':
        return t('turn.autoSub');
      case 'drop':
        return t('turn.drop', { name: this.name(), n: this.totalSeconds() });
      default: {
        if (this.offline()) return t('turn.offline');
        const bot = botTag(this.player(), this.i18n.lang());
        return bot ? t('turn.botWait', { bot }) : t('turn.wait');
      }
    }
  });

  /** Changes only when the turn (or its kind) changes, never every second. */
  readonly announcement = computed(() => {
    const t = (key: Parameters<I18nService['t']>[0], params?: Parameters<I18nService['t']>[1]) => this.i18n.t(key, params);
    switch (this.kind()) {
      case 'paused':
        return t('turn.aPaused');
      case 'you':
      case 'hurry':
        return t('turn.aYou');
      case 'pending':
        return '';
      case 'auto':
        return t('turn.aAway', { name: this.name() });
      default: {
        const bot = botTag(this.player(), this.i18n.lang());
        if (!this.player()) return '';
        return bot ? t('turn.aTheirsBot', { name: this.name(), bot: bot.toLowerCase() }) : t('turn.aTheirs', { name: this.name() });
      }
    }
  });
}
