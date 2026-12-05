import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BoardSetupComponent } from './board-setup.component';

describe('BoardSetupComponent tap-to-swap', () => {
  let fixture: ComponentFixture<BoardSetupComponent>;
  let component: BoardSetupComponent;
  const layout = Array.from({ length: 25 }, (_, i) => i + 1);

  const cell = (i: number) => fixture.nativeElement.querySelector(`[data-index="${i}"]`) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BoardSetupComponent],
      providers: [provideNoopAnimations()],
    }).compileComponents();
    fixture = TestBed.createComponent(BoardSetupComponent);
    component = fixture.componentInstance;
    component.initialLayout = [...layout];
    fixture.detectChanges();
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
});
