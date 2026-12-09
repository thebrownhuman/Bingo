import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** `.progress` bar with `role="progressbar"` and its aria values. */
@Component({
  selector: 'app-progress',
  standalone: true,
  template: `<i></i>`,
  host: {
    class: 'progress',
    role: 'progressbar',
    'aria-valuemin': '0',
    '[attr.aria-valuemax]': 'max()',
    '[attr.aria-valuenow]': 'value()',
    '[attr.aria-label]': 'label()',
    '[style.--v]': 'ratio()',
    style: 'display:block',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProgressComponent {
  readonly value = input.required<number>();
  readonly max = input.required<number>();
  readonly label = input.required<string>();
  protected readonly ratio = computed(() => {
    const max = this.max();
    return max > 0 ? Math.min(1, Math.max(0, this.value() / max)) : 0;
  });
}
