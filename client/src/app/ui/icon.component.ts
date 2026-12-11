import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Names of the `<symbol id="i-…">` icons in the sprite inlined in index.html. */
export type IconName =
  | 'crown' | 'more' | 'users' | 'check' | 'wifi-off' | 'eye' | 'replay' | 'arrow' | 'back' | 'x'
  | 'copy' | 'share' | 'shuffle' | 'help' | 'sound' | 'moon' | 'door' | 'stop' | 'user-x' | 'alert'
  | 'info' | 'bolt' | 'plus' | 'minus' | 'pause' | 'list' | 'lock' | 'qr' | 'devices' | 'key'
  | 'shield' | 'refresh' | 'grip' | 'vibrate' | 'voice' | 'bell' | 'trophy';

/**
 * One icon from the SVG sprite: `<svg icon="crown"></svg>`. Decorative by default
 * (`aria-hidden`); an icon that stands alone gets its name from the button around it.
 * Size modifiers are plain classes: `class="ic--sm"`, `ic--xs`, `ic--lg`.
 */
@Component({
  selector: 'svg[icon]',
  standalone: true,
  template: `<svg:use [attr.href]="href()" />`,
  host: { class: 'ic', 'aria-hidden': 'true', focusable: 'false' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class IconComponent {
  readonly icon = input.required<IconName>();
  protected readonly href = computed(() => `#i-${this.icon()}`);
}
