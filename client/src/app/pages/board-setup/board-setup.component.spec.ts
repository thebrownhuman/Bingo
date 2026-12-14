import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { BoardSetupComponent } from './board-setup.component';

describe('BoardSetupComponent tap-to-swap', () => {
  let fixture: ComponentFixture<BoardSetupComponent>;
  let component: BoardSetupComponent;
  const layout = Array.from({ length: 25 }, (_, i) => i + 1);

  const cell = (i: number) => fixture.nativeElement.querySelector(`[data-index="${i}"]`) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BoardSetupComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(BoardSetupComponent);
    component = fixture.componentInstance;
    component.initialLayout = [...layout];
    fixture.detectChanges();
  });

  it('ignores the ghost of a tap that just closed an overlay, but not the keyboard', () => {
    TestBed.inject(OverlayCloseGuard).markClosed();
    cell(0).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    fixture.detectChanges();
    expect(component.selected()).toBeNull();

    cell(0).click(); // detail 0, as Enter/Space give
    fixture.detectChanges();
    expect(component.selected()).toBe(0);
  });

  it('selects, then swaps on a second tap', () => {
    cell(0).click();
    fixture.detectChanges();
    expect(component.selected()).toBe(0);
    expect(cell(0).getAttribute('aria-pressed')).toBe('true');
    expect(cell(0).classList).toContain('is-selected');

    cell(7).click();
    fixture.detectChanges();
    expect(component.selected()).toBeNull();
    expect(component.cells()[0]).toBe(8);
    expect(component.cells()[7]).toBe(1);
    expect(component.announcement()).toBe('Swapped 1 and 8');
  });

  it('deselects when the same cell is tapped twice', () => {
    cell(3).click();
    cell(3).click();
    fixture.detectChanges();
    expect(component.selected()).toBeNull();
    expect(component.cells()).toEqual(layout);
  });

  it('moves focus with arrow keys and keeps a single tab stop', () => {
    cell(0).focus();
    cell(0).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(component.focusIndex()).toBe(5);
    expect(document.activeElement).toBe(cell(5));
    const tabStops = fixture.nativeElement.querySelectorAll('.arrange-cell[tabindex="0"]');
    expect(tabStops.length).toBe(1);
  });

  it('labels cells for screen readers', () => {
    expect(cell(6).getAttribute('aria-label')).toBe('Number 7, row 2, column 2');
  });

  it('emits the arranged board on Ready', () => {
    const spy = jasmine.createSpy('ready');
    component.ready.subscribe(spy);
    cell(0).click();
    cell(24).click();
    component.confirmReady();
    expect(spy).toHaveBeenCalledWith([25, ...layout.slice(1, 24), 1]);
  });

  it('shows the swap bar while a cell is picked, and Cancel clears it', () => {
    cell(0).click();
    fixture.detectChanges();
    const bar = fixture.nativeElement.querySelector('.swapbar') as HTMLElement;
    expect(bar.textContent).toContain('Swap 1 with');
    (bar.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(component.selected()).toBeNull();
    expect(fixture.nativeElement.querySelector('.swapbar')).toBeNull();
  });

  it('swaps the dragged cell with the one it is dropped on', () => {
    component.onDragStart(2);
    component.dragOverIndex.set(10);
    fixture.detectChanges();
    expect(cell(10).classList).toContain('is-drop');
    component.onDrop();
    fixture.detectChanges();
    expect(component.cells()[2]).toBe(11);
    expect(component.cells()[10]).toBe(3);
    expect(component.announcement()).toBe('Swapped 3 and 11');
    expect(component.dragSourceIndex()).toBeNull();
    expect(cell(10).classList).not.toContain('is-drop');
  });

  it('leaves the board alone when a drag ends off the board or on itself', () => {
    component.onDragStart(4);
    component.onDrop();
    expect(component.cells()).toEqual(layout);
    component.swapByDrag(4, 4);
    expect(component.cells()).toEqual(layout);
  });

  it('marks the board as a drop list and every cell as draggable', () => {
    expect(fixture.nativeElement.querySelector('.board.cdk-drop-list')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.arrange-cell.cdk-drag').length).toBe(25);
  });

  it('ignores a partial initial layout', () => {
    const other = TestBed.createComponent(BoardSetupComponent);
    other.componentInstance.initialLayout = [1, 2, null];
    other.detectChanges();
    expect(other.componentInstance.cells().length).toBe(25);
    expect([...other.componentInstance.cells()].sort((a, b) => a - b)).toEqual(layout);
  });
});

describe('BoardSetupComponent on a 6x6 board', () => {
  const sorted = (cells: readonly number[]) => [...cells].sort((a, b) => a - b);
  const id36 = Array.from({ length: 36 }, (_, i) => i + 1);

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [BoardSetupComponent] }).compileComponents();
  });

  function render(size: 5 | 6, initialLayout: (number | null)[] | null = null): ComponentFixture<BoardSetupComponent> {
    const f = TestBed.createComponent(BoardSetupComponent);
    f.componentRef.setInput('size', size);
    f.componentRef.setInput('initialLayout', initialLayout);
    f.detectChanges();
    return f;
  }

  it('deals 1 to 36 in six rows of six, and says so', () => {
    const f = render(6);
    const el: HTMLElement = f.nativeElement;
    expect(sorted(f.componentInstance.cells())).toEqual(id36);
    expect(el.querySelectorAll('[role="row"]').length).toBe(6);
    expect(el.querySelectorAll('.arrange-cell').length).toBe(36);
    expect(el.querySelector('.board')!.classList).toContain('board--6');
    expect(el.querySelector('.js-numbers')!.textContent).toContain('Numbers 1 to 36, each once.');
  });

  it('keeps a 36-cell board it was given, and shuffles within 1 to 36', () => {
    const f = render(6, [...id36].reverse());
    expect(f.componentInstance.cells()).toEqual([...id36].reverse());
    f.componentInstance.randomize();
    expect(sorted(f.componentInstance.cells())).toEqual(id36);
  });

  it('moves focus and names cells on the 6-wide grid', () => {
    const f = render(6, id36);
    const c = f.componentInstance;
    expect(c.cellLabel(36, 35)).toBe('Number 36, row 6, column 6');
    const cell = (i: number) => f.nativeElement.querySelector(`[data-index="${i}"]`) as HTMLButtonElement;
    cell(5).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(c.focusIndex()).toBe(11);
  });

  it('starts over with a fresh board when the host changes the size', () => {
    const f = render(5, Array.from({ length: 25 }, (_, i) => i + 1));
    f.componentRef.setInput('size', 6);
    f.detectChanges();
    expect(sorted(f.componentInstance.cells())).toEqual(id36);
    expect(f.nativeElement.querySelectorAll('.arrange-cell').length).toBe(36);
    expect(f.componentInstance.announcement()).toBe('The board is now 6 by 6');
    f.componentRef.setInput('size', 5);
    f.detectChanges();
    expect(sorted(f.componentInstance.cells())).toEqual(id36.slice(0, 25));
  });
});
