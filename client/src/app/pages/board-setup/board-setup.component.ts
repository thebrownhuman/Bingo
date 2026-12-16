import { Component, ElementRef, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges, computed, inject, signal } from '@angular/core';
import { CdkDrag, CdkDragMove, CdkDropList } from '@angular/cdk/drag-drop';
import { ButtonComponent } from '../../ui/button.component';
import { IconComponent } from '../../ui/icon.component';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { BOARD_SIZE, cellPosition, moveFocus, swapCells, tapCell } from './board-arrange';
import { BoardSize, WinPattern } from '../../core/models';
import { patternCells, patternNameKey } from '../../core/patterns';
import { boardRows } from '../../core/game-rules';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function randomFullLayout(size: number = BOARD_SIZE): number[] {
  return shuffle(Array.from({ length: size * size }, (_, i) => i + 1));
}

/**
 * Arrange-your-board step. Tap-to-swap (and the keyboard) is the main way
 * to move numbers; drag is a shortcut on top of it. The whole board is one
 * CDK drop list with sorting turned off, so a drag never reflows the grid:
 * the cell under the pointer is tracked while moving and the two cells trade
 * places once, on drop.
 */
@Component({
  selector: 'app-board-setup',
  imports: [TPipe, CdkDropList, CdkDrag, ButtonComponent, IconComponent],
  host: { style: 'display:contents' },
  template: `
    <div class="setup__head">
      <h1 class="h2">{{ 'bs.title' | t }}</h1>
      <p class="muted sm" id="arrange-help">{{ 'bs.help' | t }}</p>
    </div>
    @if (selectedValue() !== null) {
      <div class="swapbar" role="status">
        <span class="grow">{{ 'bs.swapBefore' | t }} <b class="swapbar__n">{{ selectedValue() }}</b> {{ 'bs.swapAfter' | t }}</span>
        <button type="button" class="btn btn--ghost" (click)="clearSelection()">{{ 'common.cancel' | t }}</button>
      </div>
    }
    <section class="board-wrap">
      <div
        class="board board--setup"
        [class.board--6]="size === 6"
        [class.has-selection]="selected() !== null"
        role="grid"
        [attr.aria-label]="'bs.aria' | t"
        aria-describedby="arrange-help"
        cdkDropList
        cdkDropListSortingDisabled
        (cdkDropListDropped)="onDrop()"
      >
        @for (row of rows; track $index) {
          <div role="row">
            @for (i of row; track i) {
              <span role="gridcell">
                <button
                  type="button"
                  class="cell arrange-cell"
                  cdkDrag
                  [cdkDragData]="i"
                  [attr.data-index]="i"
                  [class.is-selected]="selected() === i"
                  [class.is-drop]="dragOverIndex() === i"
                  [class.is-pat]="patternSet.has(i)"
                  [attr.aria-pressed]="selected() === i"
                  [attr.tabindex]="focusIndex() === i ? 0 : -1"
                  [attr.aria-label]="cellLabel(cells()[i], i)"
                  (click)="onCellClick(i, $event)"
                  (keydown)="onCellKeydown($event, i)"
                  (cdkDragStarted)="onDragStart(i)"
                  (cdkDragMoved)="onDragMoved($event)"
                >
                  <span>{{ cells()[i] }}</span>
                </button>
              </span>
            }
          </div>
        }
      </div>
      <p class="vh" aria-live="polite">{{ announcement() }}</p>
    </section>
    <div class="setup__tools">
      <button type="button" class="btn btn--sm" (click)="randomize()"><svg icon="shuffle" />{{ 'bs.shuffle' | t }}</button>
      <span class="sm muted js-numbers">{{ 'bs.numbers' | t: { n: size * size } }}@if (pattern !== 'classic') {<span class="js-setup-pattern"> · {{ 'pat.wonWith' | t: { name: (patternKey | t) } }}</span>}</span>
    </div>
    <div class="setup__acts">
      <button type="button" class="btn btn--primary btn--block" [busy]="busy" (click)="confirmReady()">
        <svg icon="check" />{{ 'bs.ready' | t }}
      </button>
      <p class="field__hint">{{ 'bs.hint' | t }}</p>
    </div>
  `,
})
export class BoardSetupComponent implements OnInit, OnChanges {
  /** Restores a previously-submitted board (e.g. after going back from "ready") instead of starting blank. */
  @Input() initialLayout: (number | null)[] | null = null;
  /** The room's board: 5x5 (1 to 25) or 6x6 (1 to 36). When the host changes it, the board starts over, shuffled. */
  @Input() size: BoardSize = BOARD_SIZE;
  /** True while the ready request is in flight: the button shows busy and ignores repeat taps. */
  @Input() busy = false;
  /** The room's winning shape: its cells get a faint outline while you arrange (Classic: none). */
  @Input() pattern: WinPattern = 'classic';
  /** Cells of the pattern on this board size. */
  get patternSet(): ReadonlySet<number> {
    const key = `${this.size}:${this.pattern}`;
    if (this.patternMemo?.key !== key) this.patternMemo = { key, cells: new Set(this.pattern === 'classic' ? [] : patternCells(this.pattern, this.size)) };
    return this.patternMemo.cells;
  }
  private patternMemo: { key: string; cells: ReadonlySet<number> } | null = null;
  get patternKey() {
    return patternNameKey(this.pattern);
  }
  @Output() ready = new EventEmitter<(number | null)[]>();

  rows: readonly (readonly number[])[] = boardRows(BOARD_SIZE);
  cells = signal<number[]>(randomFullLayout());
  /** Index being dragged, and the cell it is over: the drop target is highlighted so the swap is unambiguous. */
  dragSourceIndex = signal<number | null>(null);
  dragOverIndex = signal<number | null>(null);
  /** Tap-to-swap: the cell picked first, waiting for the cell to swap with. */
  selected = signal<number | null>(null);
  /** The number on the selected cell, for the swap bar. */
  selectedValue = computed(() => {
    const index = this.selected();
    return index === null ? null : this.cells()[index];
  });
  /** Roving tabindex: the one cell reachable with Tab; arrows move it. */
  focusIndex = signal(0);
  /** Polite live-region text after a select/swap. */
  announcement = signal('');
  private host: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly closeGuard = inject(OverlayCloseGuard);
  private readonly i18n = inject(I18nService);

  ngOnInit(): void {
    const n = this.size * this.size;
    this.rows = boardRows(this.size);
    if (this.initialLayout?.length === n && this.initialLayout.every((v): v is number => v !== null)) {
      this.cells.set([...this.initialLayout]);
    } else if (this.cells().length !== n) {
      this.cells.set(randomFullLayout(this.size));
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    const size = changes['size'];
    if (!size || size.firstChange) return;
    this.rows = boardRows(this.size);
    this.cells.set(randomFullLayout(this.size));
    this.selected.set(null);
    this.focusIndex.set(0);
    this.announcement.set(this.i18n.t('bs.nowSize', { n: this.size }));
  }

  randomize(): void {
    this.cells.set(randomFullLayout(this.size));
    this.selected.set(null);
    this.announcement.set(this.i18n.t('bs.shuffled'));
  }

  clearSelection(): void {
    this.selected.set(null);
    this.announcement.set(this.i18n.t('bs.cleared'));
  }

  cellLabel(value: number, index: number): string {
    const key = index === this.selected() ? 'bs.cellSelected' : 'bs.cell';
    const base = this.i18n.t(key, { value, pos: cellPosition(index, this.size, this.i18n.lang()) });
    return this.patternSet.has(index) ? base + this.i18n.t('pat.cellInPattern') : base;
  }

  /** Pointer or keyboard click on a cell; drops the ghost of a tap that just closed an overlay. */
  onCellClick(index: number, event: MouseEvent): void {
    if (this.closeGuard.isGhostClick(event)) return;
    this.onCellActivate(index);
  }

  /** Tap or Enter/Space on a cell: select it, deselect it, or swap it with the selected one. */
  onCellActivate(index: number): void {
    const result = tapCell(this.cells(), this.selected(), index);
    this.cells.set(result.cells);
    this.selected.set(result.selected);
    this.focusIndex.set(index);
    if (result.swapped) {
      this.announcement.set(this.i18n.t('bs.swapped', { a: result.swapped[0], b: result.swapped[1] }));
    } else if (result.selected !== null) {
      this.announcement.set(this.i18n.t('bs.selected', { n: result.cells[index] }));
    } else {
      this.announcement.set(this.i18n.t('bs.cleared'));
    }
  }

  /** Arrow keys / Home / End move focus around the grid; Escape clears a selection. */
  onCellKeydown(event: KeyboardEvent, index: number): void {
    if (event.key === 'Escape' && this.selected() !== null) {
      event.preventDefault();
      this.clearSelection();
      return;
    }
    const next = moveFocus(index, event.key, this.size);
    if (next === null) return;
    event.preventDefault();
    this.focusIndex.set(next);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
  }

  onDragStart(index: number): void {
    this.selected.set(null);
    this.dragSourceIndex.set(index);
    this.dragOverIndex.set(null);
    this.announcement.set(this.i18n.t('bs.moving', { n: this.cells()[index] }));
  }

  /** The preview ignores the pointer, so the element under it is the board cell (or the source's placeholder). */
  onDragMoved(event: CdkDragMove<number>): void {
    const { x, y } = event.pointerPosition;
    const under = document.elementFromPoint(x, y)?.closest<HTMLElement>('.board--setup [data-index]');
    const index = under ? Number(under.dataset['index']) : null;
    this.dragOverIndex.set(index !== null && index !== this.dragSourceIndex() ? index : null);
  }

  onDrop(): void {
    const from = this.dragSourceIndex();
    const to = this.dragOverIndex();
    this.dragSourceIndex.set(null);
    this.dragOverIndex.set(null);
    if (from === null || to === null) return;
    this.swapByDrag(from, to);
  }

  /** The swap a drag ends in, also used by tests (pointer geometry is not available in a headless run). */
  swapByDrag(from: number, to: number): void {
    if (from === to) return;
    const cells = this.cells();
    const a = cells[from];
    const b = cells[to];
    this.cells.set(swapCells(cells, from, to));
    this.focusIndex.set(to);
    this.announcement.set(this.i18n.t('bs.swapped', { a, b }));
  }

  confirmReady(): void {
    if (this.busy) return;
    this.ready.emit(this.cells());
  }
}
