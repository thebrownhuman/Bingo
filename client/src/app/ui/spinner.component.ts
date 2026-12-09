import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Inline spinner (`.spin`). With a `label` it also carries visually hidden text. */
@Component({
  selector: 'app-spinner',
  standalone: true,
  template: `<span class="spin" aria-hidden="true"></span>@if (label()) {<span class="vh">{{ label() }}</span>}`,
  host: { style: 'display:inline-flex' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpinnerComponent {
  readonly label = input('');
}
