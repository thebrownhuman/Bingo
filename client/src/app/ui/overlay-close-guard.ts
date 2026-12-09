import { Dialog } from '@angular/cdk/dialog';
import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

/** How long after an overlay closes a tap underneath it counts as that close's ghost click. */
export const GHOST_CLICK_MS = 450;

/**
 * Mobile ghost-click guard. On phones the tap that closes an overlay (a dialog
 * button, the scrim, a menu item, a toast's dismiss) can land a moment later
 * as a second click on whatever is now underneath it. On the board, on your
 * turn, that calls a number by accident.
 *
 * Every CDK dialog reports its close here on its own (through
 * `Dialog.afterOpened`); the room menu and the toast buttons call
 * {@link markClosed}. Board taps ask {@link isGhostClick} and drop pointer
 * clicks that arrive too soon after.
 */
@Injectable({ providedIn: 'root' })
export class OverlayCloseGuard {
  private lastClosedAt = Number.NEGATIVE_INFINITY;

  constructor() {
    inject(Dialog)
      .afterOpened.pipe(takeUntilDestroyed())
      .subscribe((ref) => ref.closed.subscribe(() => this.markClosed()));
  }

  /** An overlay just closed (or a floating control just went away under the finger). */
  markClosed(): void {
    this.lastClosedAt = Date.now();
  }

  /**
   * True for a pointer click within {@link GHOST_CLICK_MS} of the last close.
   * Keyboard-made clicks (`detail === 0`) are never ghosts.
   */
  isGhostClick(event?: MouseEvent): boolean {
    if (event && event.detail === 0) return false;
    return Date.now() - this.lastClosedAt < GHOST_CLICK_MS;
  }
}
