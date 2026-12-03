import { TestBed } from '@angular/core/testing';
import { TurnBannerComponent } from './turn-banner.component';

describe('TurnBannerComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [TurnBannerComponent] }));

  function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(TurnBannerComponent);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows your-turn prompt', () => {
    const { el } = render({ isMyTurn: true });
    expect(el.querySelector('.banner')?.classList).toContain('is-mine');
    expect(el.textContent).toContain('Your turn');
    expect(el.querySelector('[aria-live="polite"]')?.textContent).toContain('Your turn');
  });

  it('shows who we are waiting for', () => {
    const { el } = render({ isMyTurn: false, currentPlayerName: 'Maya' });
    expect(el.querySelector('.who')?.textContent?.trim()).toBe('Maya');
    expect(el.querySelector('[aria-live="polite"]')?.textContent).toContain('Waiting for Maya');
  });

  it('hides the ring when secondsLeft is null', () => {
    const { el } = render({ secondsLeft: null });
    expect(el.querySelector('.ring')).toBeNull();
  });

  it('draws the ring proportionally and flags urgency', () => {
    const { fixture, el } = render({ isMyTurn: true, secondsLeft: 15 });
    const c = fixture.componentInstance;
    expect(el.querySelector('.ring-num')?.textContent?.trim()).toBe('15');
    expect(c.ringOffset()).toBeCloseTo(c.ringLength / 2, 3);
    expect(c.urgent()).toBeFalse();

    fixture.componentRef.setInput('secondsLeft', 3);
    fixture.detectChanges();
    expect(c.urgent()).toBeTrue();
    expect(el.querySelector('.ring')?.getAttribute('aria-label')).toBe('3 seconds left');
  });
});
