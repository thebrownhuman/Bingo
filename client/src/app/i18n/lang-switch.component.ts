import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { I18nService } from './i18n.service';
import { TPipe } from './t.pipe';
import { LANGS, LANG_NAMES, Lang } from './types';

/**
 * The language choice. `chip` is one top-bar button that names the other
 * language ("हिन्दी" while English is on); `segmented` shows both side by side
 * (for the profile and the room menu). Each name is in its own script, with its own `lang`.
 */
@Component({
  selector: 'app-lang-switch',
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (variant() === 'segmented') {
      <div class="lang-seg" role="group" [attr.aria-label]="'lang.label' | t">
        @for (l of langs; track l) {
          <button type="button" class="lang-seg__b js-lang-{{ l }}" [attr.lang]="l" [attr.aria-pressed]="i18n.lang() === l"
                  (click)="i18n.setLang(l)">{{ names[l] }}</button>
        }
      </div>
    } @else {
      <button type="button" class="icon-btn icon-btn--plain lang-chip js-lang-toggle" [attr.lang]="other()"
              [attr.aria-label]="'lang.switch' | t" (click)="i18n.setLang(other())">{{ names[other()] }}</button>
    }
  `,
  styles: `
    .lang-chip{width:auto;min-width:44px;padding:0 12px;font-weight:600;font-size:var(--fs-sm);white-space:nowrap}
    .lang-seg{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;padding:3px;border-radius:12px;background:var(--inset);border:var(--bw-line) solid var(--line)}
    .lang-seg__b{min-height:40px;padding:0 10px;border:0;border-radius:9px;background:none;font-weight:600;font-size:var(--fs-sm);color:var(--ink)}
    .lang-seg__b[aria-pressed="true"]{background:var(--paper);box-shadow:var(--lift-1);outline:var(--bw-line) solid var(--edge)}
    .lang-seg__b:focus-visible{outline:3px solid var(--focus);outline-offset:-3px}
  `,
  host: { style: 'display:contents' },
})
export class LangSwitchComponent {
  protected readonly i18n = inject(I18nService);
  readonly variant = input<'chip' | 'segmented'>('chip');
  protected readonly langs = LANGS;
  protected readonly names = LANG_NAMES;
  protected readonly other = computed<Lang>(() => (this.i18n.lang() === 'en' ? 'hi' : 'en'));
}
