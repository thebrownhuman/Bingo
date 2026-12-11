import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PublicPlayer } from '../../core/models';
import { presenceOf } from '../../core/game-rules';
import { AvatarBadge, AvatarComponent } from '../../ui/avatar.component';
import { IconComponent } from '../../ui/icon.component';
import { botTag } from '../shared/bots';

/** Under this many seconds your own turn turns red and the timer pulses (DESIGN 6). */
export const HURRY_SECONDS = 6;

export type TurnKind = 'you' | 'hurry' | 'pending' | 'them' | 'drop' | 'auto' | 'paused';

/**
 * Turn panel: whose turn it is, the countdown, and the special cases from the
 * server contract (away player auto-called, dropped player still on the
 * clock, game paused). The visible text can change every second (the timer),
 * so screen readers get a separate polite line that changes only with the turn.
 */
@Component({
  selector: 'app-turn-banner',
  imports: [AvatarComponent, IconComponent],
  host: { style: 'display:contents' },
  template: `
    <section class="turn turn--{{ cssKind() }}" aria-label="Turn">
      @if (showAvatar() && player(); as p) {
        <app-avatar [name]="p.displayName" [seat]="seat()" [away]="kind() === 'auto'" [badges]="avatarBadges()" />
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
            <div class="timer" [style.--p]="fraction()" role="timer" [attr.aria-label]="seconds() + ' seconds left'">
              <span aria-hidden="true">{{ seconds() }}</span>
            </div>
          }
        }
      }
    </section>
    <p class="vh" role="status" aria-live="polite">{{ announcement() }}</p>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TurnBannerComponent {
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

  readonly kind = computed<TurnKind>(() => {
    if (this.paused()) return 'paused';
    if (this.isMyTurn()) {
      if (this.pendingNumber() !== null) return 'pending';
      const s = this.seconds();
      return s !== null && s < HURRY_SECONDS ? 'hurry' : 'you';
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

  private readonly name = computed(() => this.player()?.displayName ?? 'Someone');

  readonly heading = computed(() => {
    switch (this.kind()) {
      case 'paused':
        return 'Game paused';
      case 'pending':
        return `Calling ${this.pendingNumber()}…`;
      case 'you':
      case 'hurry':
        return 'Your turn';
      case 'auto':
        return `${this.name()} is away`;
      default:
        return this.player() ? `${this.name()}'s turn` : 'Waiting…';
    }
  });

  readonly sub = computed(() => {
    switch (this.kind()) {
      case 'paused':
        return 'No players are online. It picks up when one comes back.';
      case 'pending':
        return 'Sending it to the table.';
      case 'hurry':
        return `${this.seconds()} ${this.seconds() === 1 ? 'second' : 'seconds'}, then we pick one for you.`;
      case 'you':
        return 'Tap an open number to call it.';
      case 'auto':
        return 'Calling a number for them…';
      case 'drop':
        return `${this.name()} lost connection. Their ${this.totalSeconds()} s still count.`;
      default: {
        if (this.offline()) return "You'll see their call once you're back.";
        const bot = botTag(this.player());
        return bot ? `${bot}. Wait for its call.` : 'Wait for their call.';
      }
    }
  });

  /** Changes only when the turn (or its kind) changes, never every second. */
  readonly announcement = computed(() => {
    switch (this.kind()) {
      case 'paused':
        return 'Game paused. No players are online.';
      case 'you':
      case 'hurry':
        return 'Your turn. Tap a number.';
      case 'pending':
        return '';
      case 'auto':
        return `${this.name()} is away. Calling a number for them.`;
      default: {
        const bot = botTag(this.player());
        return this.player() ? `${this.name()}'s turn${bot ? ` (${bot.toLowerCase()})` : ''}.` : '';
      }
    }
  });
}
