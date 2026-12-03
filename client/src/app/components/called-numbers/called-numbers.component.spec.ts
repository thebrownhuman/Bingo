import { TestBed } from '@angular/core/testing';
import { CalledNumbersComponent } from './called-numbers.component';

describe('CalledNumbersComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [CalledNumbersComponent] }));

  function render(nums: number[]) {
    const fixture = TestBed.createComponent(CalledNumbersComponent);
    fixture.componentRef.setInput('calledNumbers', nums);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows latest big, history newest first, and count', () => {
    const { el } = render([4, 17, 9]);
    expect(el.querySelector('.latest')?.textContent?.trim()).toBe('9');
    const chips = Array.from(el.querySelectorAll('.chip')).map((c) => c.textContent?.trim());
    expect(chips).toEqual(['17', '4']);
    expect(el.querySelector('.count')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('3 / 25');
  });

  it('announces the latest number politely', () => {
    const { el } = render([12]);
    const live = el.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toContain('Number 12 called');
  });

  it('handles empty state', () => {
    const { el } = render([]);
    expect(el.querySelector('.latest.is-empty')).toBeTruthy();
    expect(el.querySelector('.chip')).toBeNull();
    expect(el.textContent).toContain('No numbers called yet');
  });
});
