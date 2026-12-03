import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

const COLORS = ['#ff3b30', '#ffcc00', '#34c759', '#007aff', '#af52de', '#ff9500'];

/**
 * Pure-CSS confetti burst that fills its positioned parent. Decorative only
 * (aria-hidden) and hidden entirely under prefers-reduced-motion.
 */
@Component({
  selector: 'app-confetti',
  standalone: true,
  template: `
    @for (c of pieces(); track $index) {
      <span
        class="piece"
        [class.circle]="c.circle"
        [style.left.%]="c.left"
        [style.background]="c.color"
        [style.animation-delay.s]="c.delay"
        [style.animation-duration.s]="c.duration"
        [style.--drift]="c.drift + 'px'"
        [style.--spin]="c.spin + 'deg'"
      ></span>
    }
  `,
  styleUrl: './confetti.component.css',
  host: { 'aria-hidden': 'true' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfettiComponent {
  readonly count = input(36);

  readonly pieces = computed(() =>
    Array.from({ length: this.count() }, (_, i) => {
      // Deterministic pseudo-random spread so renders are stable.
      const r = (n: number) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
      return {
        left: Math.round(r(1) * 100),
        delay: +(r(2) * 1.8).toFixed(2),
        duration: +(2.6 + r(3) * 1.8).toFixed(2),
        drift: Math.round((r(4) - 0.5) * 120),
        spin: Math.round(r(5) * 720 - 360),
        color: COLORS[i % COLORS.length],
        circle: i % 3 === 0,
      };
    }),
  );
}
