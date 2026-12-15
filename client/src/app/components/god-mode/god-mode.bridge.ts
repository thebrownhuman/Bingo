import { Injectable, signal } from '@angular/core';

/**
 * Links the game room's board to the game options component, which renders
 * only for a holder. The room provides one per page; the board reads
 * `picked` to highlight a cell and hands taps to `tap` while it is on.
 */
@Injectable()
export class GodModeBridge {
  /** Board index picked as the first cell of a swap, or null. */
  readonly picked = signal<number | null>(null);
  /** Installed by the options component while it is shown. */
  tap: ((index: number) => void) | null = null;
  /** Installed by the options component while it is shown: swaps two cells in one go (the suggested pair). */
  swapPair: ((a: number, b: number) => void) | null = null;
}
