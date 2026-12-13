import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { initials } from '../components/shared/names';
import { PublicAvatar, avatarPhotoSrc, avatarSwatch } from '../core/avatars';
import { IconComponent } from './icon.component';

export type AvatarBadge = 'host' | 'ready' | 'away' | 'recon';

/** CSS colour for a seat: players keep `--p1..--p8` in join order. */
export function seatColor(seat: number): string {
  const n = ((Math.max(0, Math.floor(seat)) % 8) + 8) % 8;
  return `var(--p${n + 1})`;
}

/**
 * A player's avatar: their photo, else their emoji on its palette colour,
 * else (no choice made) the initials disc in the seat colour. Optional corner
 * badges (host crown, ready tick, away, reconnecting spinner). Decorative:
 * the row or button around it carries the accessible name.
 */
@Component({
  selector: 'app-avatar',
  standalone: true,
  imports: [IconComponent],
  template: `@if (photo(); as src) {
      <img class="avatar__img" [src]="src" alt="" decoding="async" loading="lazy" (error)="broken.set(src)" />
    } @else if (emoji(); as e) {
      <span class="avatar__emoji">{{ e }}</span>
    } @else {
      {{ letters() }}
    }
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
    '[class.avatar--pick]': '!!emoji() || !!photo()',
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
  /** The player's chosen avatar (from the server); null or missing shows initials. */
  readonly avatar = input<PublicAvatar | null | undefined>(null);
  /** A photo that failed to load falls back to the emoji or initials. */
  protected readonly broken = signal<string | null>(null);
  protected readonly letters = computed(() => initials(this.name()));
  protected readonly photo = computed(() => {
    const src = avatarPhotoSrc(this.avatar());
    return src && src !== this.broken() ? src : null;
  });
  protected readonly emoji = computed(() => (avatarSwatch(this.avatar()?.color) ? this.avatar()?.emoji || null : null));
  protected readonly color = computed(() => (this.emoji() ? avatarSwatch(this.avatar()?.color) : null) ?? seatColor(this.seat()));
}
