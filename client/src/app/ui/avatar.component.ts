import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { initials } from '../components/shared/names';
import { IconComponent } from './icon.component';

export type AvatarBadge = 'host' | 'ready' | 'away' | 'recon';

/** CSS colour for a seat: players keep `--p1..--p8` in join order. */
export function seatColor(seat: number): string {
  const n = ((Math.max(0, Math.floor(seat)) % 8) + 8) % 8;
  return `var(--p${n + 1})`;
}

/**
 * Initials disc in the seat colour, with optional corner badges (host crown,
 * ready tick, away, reconnecting spinner). Decorative: the row or button around
 * it carries the accessible name.
 */
@Component({
  selector: 'app-avatar',
  standalone: true,
  imports: [IconComponent],
  template: `{{ letters() }}
    @for (b of badges(); track b) {
      <span class="avatar__b avatar__b--{{ b }}">
        @switch (b) {
          @case ('host') { <svg icon="crown"></svg> }
          @case ('ready') { <svg icon="check"></svg> }
          @case ('away') { <svg icon="wifi-off"></svg> }
          @case ('recon') { <span class="spin"></span> }
        }
      </span>
    }`,
  host: {
    class: 'avatar',
    'aria-hidden': 'true',
    '[class.avatar--sm]': 'size() === "sm"',
    '[class.avatar--md]': 'size() === "md"',
    '[class.avatar--lg]': 'size() === "lg"',
    '[class.is-turn]': 'turn()',
    '[class.is-away]': 'away()',
    '[style.--c]': 'color()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AvatarComponent {
  readonly name = input.required<string>();
  readonly seat = input(0);
  readonly size = input<'sm' | 'default' | 'md' | 'lg'>('default');
  readonly turn = input(false);
  readonly away = input(false);
  readonly badges = input<readonly AvatarBadge[]>([]);
  protected readonly letters = computed(() => initials(this.name()));
  protected readonly color = computed(() => seatColor(this.seat()));
}
