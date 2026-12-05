import { Component, ElementRef, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LayoutModule } from '@progress/kendo-angular-layout';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { cellPosition, moveFocus, swapCells, tapCell } from './board-arrange';
import { DataMoveEvent, DragEndEvent, DragOverEvent, DragStartEvent, SortableModule } from '@progress/kendo-angular-sortable';

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function randomFullLayout(): number[] {
  return shuffle(Array.from({ length: 25 }, (_, i) => i + 1));
}

@Component({
  selector: 'app-board-setup',
  standalone: true,
  imports: [CommonModule, LayoutModule, ButtonsModule, SortableModule],
  templateUrl: './board-setup.component.html',
})
export class BoardSetupComponent implements OnInit {
  @Input() readyCount = 0;
  @Input() totalPlayers = 0;
  /** Restores a previously-submitted board (e.g. after going back from "ready") instead of starting blank. */
  @Input() initialLayout: (number | null)[] | null = null;
  /** True while the ready request is in flight — the Ready button stays disabled so it can't be double-submitted. */
  @Input() busy = false;
  @Output() ready = new EventEmitter<(number | null)[]>();

  cells = signal<number[]>(randomFullLayout());
  /** Index currently being dragged, and the index it's hovering over — both get highlighted so the swap is unambiguous. */
  dragSourceIndex = signal<number | null>(null);
  dragOverIndex = signal<number | null>(null);
  /** Tap-to-swap: the cell picked first, waiting for the cell to swap with. */
  selected = signal<number | null>(null);
  /** Roving tabindex: the one cell reachable with Tab; arrows move it. */
  focusIndex = signal(0);
  /** Polite live-region text after a select/swap. */
  announcement = signal('');
  private host: ElementRef<HTMLElement> = inject(ElementRef);

  ngOnInit(): void {
    if (this.initialLayout?.every((n): n is number => n !== null)) {
      this.cells.set([...this.initialLayout]);
    }
  }

  randomize(): void {
    this.cells.set(randomFullLayout());
    this.selected.set(null);
    this.announcement.set('Board shuffled');
  }

  cellLabel(value: number, index: number): string {
    const state = index === this.selected() ? ', selected' : '';
    return `Number ${value}, ${cellPosition(index)}${state}`;
  }

  /** Tap or Enter/Space on a cell: select it, deselect it, or swap it with the selected one. */
  onCellActivate(index: number): void {
    const before = this.selected();
    const result = tapCell(this.cells(), before, index);
    this.cells.set(result.cells);
    this.selected.set(result.selected);
    this.focusIndex.set(index);
    if (result.swapped) {
      this.announcement.set(`Swapped ${result.swapped[0]} and ${result.swapped[1]}`);
    } else if (result.selected !== null) {
      this.announcement.set(`${result.cells[index]} selected. Choose a number to swap with.`);
    } else {
      this.announcement.set('Selection cleared');
    }
  }

  /** Arrow keys / Home / End move focus around the 5×5 grid; Escape clears a selection. */
  onCellKeydown(event: KeyboardEvent, index: number): void {
    if (event.key === 'Escape' && this.selected() !== null) {
      event.preventDefault();
      this.selected.set(null);
      this.announcement.set('Selection cleared');
      return;
    }
    const next = moveFocus(index, event.key);
    if (next === null) return;
    event.preventDefault();
    this.focusIndex.set(next);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
  }

  /**
   * Kendo's Sortable fires `dataMove` on every cell you pass over mid-drag
   * (not just the final drop) and its default behavior is a list-reorder —
   * shifting every item in between. Neither fits a swap-two-cells board, so
   * every one of these is cancelled; the actual swap happens once, in
   * `onDragEnd`, between the drag's start and end positions.
   */
  onDataMove(event: DataMoveEvent): void {
    event.preventDefault();
  }

  onDragStart(event: DragStartEvent): void {
    this.selected.set(null);
    this.dragSourceIndex.set(event.index);
  }

  onDragOver(event: DragOverEvent): void {
    this.dragOverIndex.set(event.index);
  }

  onDragLeave(): void {
    this.dragOverIndex.set(null);
  }

  onDragEnd(event: DragEndEvent): void {
    const from = this.dragSourceIndex();
    const to = event.index;
    if (from !== null && to >= 0 && to !== from) {
      this.cells.set(swapCells(this.cells(), from, to));
    }
    this.dragSourceIndex.set(null);
    this.dragOverIndex.set(null);
  }

  confirmReady(): void {
    if (this.busy) return;
    this.ready.emit(this.cells());
  }

  /** Lets the button show its normal pressed/focus feedback briefly, then clears it, instead of it staying stuck until the next tap elsewhere. */
  blurAfterDelay(el: EventTarget | null, delay = 200): void {
    setTimeout(() => (el as HTMLElement)?.blur(), delay);
  }
}
