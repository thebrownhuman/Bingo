import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { AVATAR_COLORS, AVATAR_COLOR_KEYS, AVATAR_EMOJIS } from '../../core/avatars';
import { I18nService } from '../../i18n/i18n.service';
import { MessageKey } from '../../i18n/messages';
import { TPipe } from '../../i18n/t.pipe';

export interface EmojiChoice {
  emoji: string;
  color: string;
}

const COLOR_NAMES: Record<string, MessageKey> = {
  coral: 'ep.coral', tangerine: 'ep.tangerine', sunflower: 'ep.sunflower', lime: 'ep.lime', mint: 'ep.mint', teal: 'ep.teal',
  sky: 'ep.sky', indigo: 'ep.indigo', grape: 'ep.grape', rose: 'ep.rose', slate: 'ep.slate', sand: 'ep.sand',
};

/**
 * The emoji grid and the colour swatches behind it: two radio groups (arrow
 * keys move within each, as native radios do). Emits every change; the
 * parent decides when to save.
 */
@Component({
  selector: 'app-emoji-picker',
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset class="ep__set">
      <legend class="ep__legend">{{ 'ep.emoji' | t }}</legend>
      <div class="ep__grid">
        @for (e of emojis; track e; let i = $index) {
          <label class="ep__emoji" [class.is-on]="e === value()?.emoji" [style.--sw]="swatch()">
            <input type="radio" class="vh js-emoji" [name]="name() + '-emoji'" [value]="e" [checked]="e === value()?.emoji"
                   [attr.aria-label]="'ep.emojiN' | t: { n: i + 1 }" (change)="pick({ emoji: e, color: colorOrFirst() })" />
            <span aria-hidden="true">{{ e }}</span>
          </label>
        }
      </div>
    </fieldset>
    <fieldset class="ep__set">
      <legend class="ep__legend">{{ 'ep.background' | t }}</legend>
      <div class="ep__colors">
        @for (c of colors; track c) {
          <label class="ep__color" [class.is-on]="c === value()?.color" [style.--sw]="swatchOf(c)">
            <input type="radio" class="vh js-color" [name]="name() + '-color'" [value]="c" [checked]="c === value()?.color"
                   [attr.aria-label]="colorName(c)" (change)="pick({ emoji: emojiOrFirst(), color: c })" />
          </label>
        }
      </div>
    </fieldset>
  `,
  styles: `
    :host{display:flex;flex-direction:column;gap:var(--s-3)}
    .ep__set{border:0;margin:0;padding:0;min-width:0}
    .ep__legend{font-size:var(--fs-sm);font-weight:700;color:var(--ink-2);padding:0;margin-bottom:var(--s-2)}
    .ep__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(40px,1fr));gap:6px}
    .ep__emoji{position:relative;display:grid;place-items:center;aspect-ratio:1;min-height:40px;border-radius:var(--r-md);cursor:pointer;
      font-size:22px;line-height:1;font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif;
      background:var(--inset);border:var(--bw-line) solid transparent;transition:transform .12s ease}
    .ep__emoji:hover{transform:translateY(-1px)}
    .ep__emoji.is-on{background:var(--sw, var(--mus));border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-1)}
    .ep__colors{display:flex;flex-wrap:wrap;gap:8px}
    .ep__color{position:relative;width:36px;height:36px;border-radius:50%;cursor:pointer;background:var(--sw);
      border:var(--bw-line) solid var(--line)}
    .ep__emoji input,.ep__color input{top:50%;left:50%}
    .ep__color.is-on{border:var(--bw-edge) solid var(--edge);box-shadow:0 0 0 3px var(--paper),0 0 0 5px var(--edge)}
    .ep__emoji:has(input:focus-visible),.ep__color:has(input:focus-visible){outline:3px solid var(--focus, var(--edge));outline-offset:2px}
    @media (prefers-reduced-motion: reduce){.ep__emoji{transition:none}.ep__emoji:hover{transform:none}}
  `,
})
export class EmojiPickerComponent {
  /** Distinguishes the radio groups when two pickers share a page. */
  private readonly i18n = inject(I18nService);
  readonly name = input('avatar');
  readonly value = input<EmojiChoice | null>(null);
  readonly changed = output<EmojiChoice>();

  protected readonly emojis = AVATAR_EMOJIS;
  protected readonly colors = AVATAR_COLOR_KEYS;
  protected readonly swatch = computed(() => this.swatchOf(this.colorOrFirst()));

  protected swatchOf(color: string): string {
    return AVATAR_COLORS[color] ?? AVATAR_COLORS['sunflower'];
  }

  protected colorName(color: string): string {
    const key = COLOR_NAMES[color];
    return key ? this.i18n.t(key) : color;
  }

  protected colorOrFirst(): string {
    const c = this.value()?.color;
    return c && AVATAR_COLORS[c] ? c : AVATAR_COLOR_KEYS[0];
  }

  protected emojiOrFirst(): string {
    const e = this.value()?.emoji;
    return e && AVATAR_EMOJIS.includes(e) ? e : AVATAR_EMOJIS[0];
  }

  protected pick(choice: EmojiChoice): void {
    this.changed.emit(choice);
  }
}
