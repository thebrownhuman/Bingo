import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent, IconName } from './icon.component';

export type ChipKind = 'plain' | 'ready' | 'host' | 'away' | 'live' | 'you';

/** `.chip` with a text label (colour is never the only cue) and an optional icon. */
@Component({
  selector: 'app-chip',
  standalone: true,
  imports: [IconComponent],
  template: `@if (icon(); as name) {<svg [icon]="name"></svg>}<ng-content />`,
  host: {
    class: 'chip',
    '[class.chip--ready]': 'kind() === "ready"',
    '[class.chip--host]': 'kind() === "host"',
    '[class.chip--away]': 'kind() === "away"',
    '[class.chip--live]': 'kind() === "live"',
    '[class.chip--you]': 'kind() === "you"',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChipComponent {
  readonly kind = input<ChipKind>('plain');
  readonly icon = input<IconName | null>(null);
}
