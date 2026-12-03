import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

const RING_RADIUS = 18;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** "Your turn" / "Waiting for X…" banner with an optional countdown ring. */
@Component({
  selector: 'app-turn-banner',
  standalone: true,
  templateUrl: './turn-banner.component.html',
  styleUrl: './turn-banner.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TurnBannerComponent {
  readonly isMyTurn = input(false);
  readonly currentPlayerName = input<string | null>(null);
  /** Seconds left on the turn timer, or null to hide the ring. */
  readonly secondsLeft = input<number | null>(null);
  /** Full turn length the ring is measured against (server turn timeout). */
  readonly totalSeconds = input(30);
  /** At or below this many seconds the ring turns urgent. */
  readonly urgentAt = input(5);

  readonly ringRadius = RING_RADIUS;
  readonly ringLength = RING_LENGTH;

  readonly seconds = computed(() => {
    const s = this.secondsLeft();
    return s === null ? null : Math.max(0, Math.ceil(s));
  });

  readonly ringOffset = computed(() => {
    const s = this.seconds();
    const total = Math.max(1, this.totalSeconds());
    const fraction = s === null ? 1 : Math.min(1, s / total);
    return RING_LENGTH * (1 - fraction);
  });

  readonly urgent = computed(() => {
    const s = this.seconds();
    return s !== null && s <= this.urgentAt();
  });

  /** Short text for the live region — changes only when the turn changes, not every second. */
  readonly announcement = computed(() =>
    this.isMyTurn()
      ? 'Your turn. Tap a number.'
      : this.currentPlayerName()
        ? `Waiting for ${this.currentPlayerName()}.`
        : 'Waiting.',
  );
}
