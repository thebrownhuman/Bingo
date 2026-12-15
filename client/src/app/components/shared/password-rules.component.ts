import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { passwordChecks } from '../../core/password-rules';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

/** Live checklist for a new password; the server checks the same rules again. */
@Component({
  selector: 'app-password-rules',
  imports: [TPipe, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="rules">
      @for (rule of checks(); track rule.label) {
        <li [class.ok]="rule.ok"><svg icon="check" />{{ rule.label }}<span class="vh">{{ (rule.ok ? 'pr.done' : 'pr.notYet') | t }}</span></li>
      }
    </ul>
  `,
})
export class PasswordRulesComponent {
  readonly password = input('');
  private readonly i18n = inject(I18nService);
  protected readonly checks = computed(() => passwordChecks(this.password(), this.i18n.lang()));
}
