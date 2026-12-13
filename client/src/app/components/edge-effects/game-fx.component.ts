import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input } from '@angular/core';

/**
 * The look of the edge-of-seat effects (EdgeEffects binds the classes and
 * data attributes on the game screen), plus a screen-reader line for "one
 * away". Renders no box of its own: the status line is visually hidden and
 * absolutely positioned, so it never takes a cell in the game grid.
 *
 * Only outlines, shadows, opacity and filters: nothing takes layout space or
 * adds overflow, so the fit-screen rules hold. `data-fx` on `.game`: full
 * moves, reduced stays still, off shows none of it.
 */
@Component({
  selector: 'app-game-fx',
  host: { style: 'display:contents' },
  template: `<p class="vh" role="status" aria-live="polite">{{ announcement() }}</p>`,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .game .board-wrap{position:relative}
    .game .board-wrap::after{content:"";position:absolute;inset:0;border-radius:22px;pointer-events:none;opacity:0;z-index:3;
      box-shadow:0 0 0 3px var(--mus),0 0 22px 4px color-mix(in srgb,var(--mus) 70%,transparent);transition:opacity var(--dur-2)}
    .game:not([data-fx=off]) .board-wrap.fx-one-away::after{opacity:.85}
    .game[data-fx=full] .board-wrap.fx-one-away::after{animation:fx-beat 1.3s ease-in-out infinite}
    @keyframes fx-beat{0%,60%,100%{opacity:.35}12%{opacity:1}24%{opacity:.55}36%{opacity:.9}}
    .game:not([data-fx=off]) .cell.is-near{outline:2px solid color-mix(in srgb,var(--mus) 80%,transparent);outline-offset:1px}
    .game:not([data-fx=off]) .cell.is-key{outline:3px solid var(--mus);outline-offset:1px;box-shadow:0 0 14px 3px color-mix(in srgb,var(--mus) 65%,transparent)}
    .game[data-fx=full] .cell.is-key{animation:fx-glow 1.3s ease-in-out infinite}
    @keyframes fx-glow{50%{box-shadow:0 0 6px 1px color-mix(in srgb,var(--mus) 40%,transparent)}}
    .game[data-fx=full] .cell.is-spark{animation:fx-spark .9s ease-out both}
    @keyframes fx-spark{0%{filter:brightness(1)}25%{filter:brightness(1.5) saturate(1.3);box-shadow:0 0 16px 4px var(--mus)}100%{filter:none}}
    .game:not([data-fx=off])[data-clock=warm] .turn .timer{box-shadow:0 0 0 3px var(--mus),0 0 16px 3px color-mix(in srgb,var(--mus) 75%,transparent);border-radius:50%}
    .game:not([data-fx=full]) .turn--hurry .timer{animation:none}
    .game:not([data-fx=off]) .pl.is-hot .avatar{outline:2px solid var(--red);outline-offset:2px;border-radius:50%}
    .game:not([data-fx=off]) .pl.is-hot .pl__n{color:var(--red-text)}
    @media (prefers-reduced-motion:reduce){.game .board-wrap::after,.game .cell.is-key,.game .cell.is-spark{animation:none!important}}
  `,
})
export class GameFxComponent {
  /** The numbers that would give me BINGO, or null when I am not one away. */
  readonly oneAway = input<number[] | null>(null);
  /** Effects not switched off. */
  readonly on = input(true);

  readonly announcement = computed(() => {
    const n = this.oneAway();
    if (!this.on() || !n?.length) return '';
    return `One away: ${n.join(' or ')} gives you BINGO.`;
  });
}
