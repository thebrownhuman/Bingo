import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Latest called number (big, pops in) + compact history chips, newest first. */
@Component({
  selector: 'app-called-numbers',
  standalone: true,
  templateUrl: './called-numbers.component.html',
  styleUrl: './called-numbers.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CalledNumbersComponent {
  /** Numbers in the order they were called (oldest first, as the server sends them). */
  readonly calledNumbers = input<number[]>([]);
  /** Total numbers on a board. */
  readonly total = input(25);

  readonly latest = computed<number | null>(() => {
    const list = this.calledNumbers();
    return list.length ? list[list.length - 1] : null;
  });

  /** Single-item list so the @for re-creates the element (and replays the pop) on every new number. */
  readonly latestList = computed(() => {
    const n = this.latest();
    return n === null ? [] : [n];
  });

  /** Everything before the latest, newest first. */
  readonly history = computed(() => this.calledNumbers().slice(0, -1).reverse());

  readonly count = computed(() => this.calledNumbers().length);

  readonly announcement = computed(() => {
    const n = this.latest();
    return n === null ? '' : `Number ${n} called. ${this.count()} of ${this.total()} called.`;
  });
}
