import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { passwordChecks } from '../../core/password-rules';
import { IconComponent } from '../../ui/icon.component';

/** Live checklist for a new password; the server checks the same rules again. */
@Component({
  selector: 'app-password-rules',
  imports: [IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="rules">
      @for (rule of checks(); track rule.label) {
        <li [class.ok]="rule.ok"><svg icon="check" />{{ rule.label }}<span class="vh">{{ rule.ok ? ': done' : ': not yet' }}</span></li>
      }
    </ul>
  `,
})
export class PasswordRulesComponent {
  readonly password = input('');
  protected readonly checks = computed(() => passwordChecks(this.password()));
}
