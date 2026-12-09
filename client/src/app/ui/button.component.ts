import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Busy state for a `.btn`: `<button class="btn btn--primary" [busy]="saving()">Save</button>`.
 * While busy the button shows a spinner before its (kept) label, announces
 * `aria-busy`/`aria-disabled`, and ignores clicks (CSS `pointer-events: none`;
 * callers still guard keyboard re-entry with their own in-flight flag).
 */
@Component({
  selector: 'button[busy]',
  standalone: true,
  template: `@if (busy()) {<span class="spin" aria-hidden="true"></span>}<ng-content />`,
  host: {
    '[attr.aria-busy]': 'busy() ? "true" : null',
    '[attr.aria-disabled]': 'busy() ? "true" : null',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ButtonComponent {
  readonly busy = input(false);
}
