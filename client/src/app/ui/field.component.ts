import { ChangeDetectionStrategy, Component, Directive, computed, inject, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { IconComponent } from './icon.component';
import { TPipe } from '../i18n/t.pipe';

let nextFieldId = 0;

/**
 * Labelled text field (DESIGN 8, Forms): the label is always visible, hint and error
 * sit under the input and are tied to it with `aria-describedby`; an error also sets
 * `aria-invalid`. Put a native input with `fieldInput` inside:
 *
 *   <app-field label="Username" [error]="err()"><input fieldInput [(ngModel)]="u" /></app-field>
 *
 * `revealable` adds the show/hide toggle for passwords.
 */
@Component({
  selector: 'app-field',
  standalone: true,
  imports: [TPipe, IconComponent, NgTemplateOutlet],
  template: `
    <label class="field__label" [attr.for]="inputId">{{ label() }}</label>
    <!-- One <ng-content> only: Angular projects into a single slot, so both branches use this template. -->
    <ng-template #control><ng-content /></ng-template>
    @if (revealable()) {
      <div class="field__control">
        <ng-container [ngTemplateOutlet]="control" />
        <button type="button" class="field__btn" (click)="revealed.set(!revealed())"
                [attr.aria-label]="(revealed() ? 'common.hidePassword' : 'common.showPassword') | t"
                [attr.aria-pressed]="revealed()" [attr.aria-controls]="inputId">
          <svg icon="eye"></svg>
        </button>
      </div>
    } @else {
      <ng-container [ngTemplateOutlet]="control" />
    }
    @if (hint() || count()) {
      <div class="field__meta">
        <span class="field__hint" [id]="hintId">{{ hint() }}</span>
        @if (count()) {<span class="field__count num" aria-hidden="true">{{ count() }}</span>}
      </div>
    }
    @if (error()) {
      <p class="field__error" [id]="errorId"><svg icon="alert" class="ic--sm"></svg>{{ error() }}</p>
    }
    <ng-content select="[fieldExtra]" />`,
  host: { class: 'field', '[class.is-invalid]': '!!error()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FieldComponent {
  readonly label = input.required<string>();
  readonly hint = input('');
  readonly error = input<string | null>(null);
  /** Optional live counter text, e.g. "14 / 72 bytes" (decorative; the hint/error says it in words). */
  readonly count = input('');
  readonly revealable = input(false);
  readonly revealed = signal(false);

  private readonly uid = `fld-${++nextFieldId}`;
  readonly inputId = `${this.uid}-input`;
  readonly hintId = `${this.uid}-hint`;
  readonly errorId = `${this.uid}-error`;

  readonly describedBy = computed(() => {
    const ids: string[] = [];
    if (this.hint() || this.count()) ids.push(this.hintId);
    if (this.error()) ids.push(this.errorId);
    return ids.length ? ids.join(' ') : null;
  });
}

/** Marks the native input inside an `app-field`; wires id, class and aria to the field. */
@Directive({
  selector: 'input[fieldInput]',
  standalone: true,
  host: {
    class: 'field__input',
    '[id]': 'field.inputId',
    '[attr.aria-describedby]': 'field.describedBy()',
    '[attr.aria-invalid]': 'field.error() ? "true" : null',
    '[attr.type]': 'type()',
  },
})
export class FieldInputDirective {
  protected readonly field = inject(FieldComponent);
  /** The input's own type; a revealable field flips password <-> text. */
  readonly fieldType = input('text', { alias: 'type' });
  protected readonly type = computed(() =>
    this.field.revealable() ? (this.field.revealed() ? 'text' : 'password') : this.fieldType(),
  );
}
