import { TestBed } from '@angular/core/testing';
import { PublicPlayer } from '../../core/models';
import { TurnBannerComponent } from './turn-banner.component';

function player(over: Partial<PublicPlayer> = {}): PublicPlayer {
  return {
    userId: 'u2',
    displayName: 'Theo',
    role: 'player',
    ready: true,
    connected: true,
    away: false,
    linesCompleted: 0,
    quit: false,
    ...over,
  };
}

describe('TurnBannerComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [TurnBannerComponent] }));

  function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(TurnBannerComponent);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const live = (el: HTMLElement) => el.querySelector('[aria-live="polite"]')?.textContent?.trim();

  it('shows your turn with the timer', () => {
    const { el } = render({ isMyTurn: true, secondsLeft: 18 });
    expect(el.querySelector('.turn')?.classList).toContain('turn--you');
    expect(el.querySelector('.turn__h')?.textContent).toBe('Your turn');
    expect(el.querySelector('.timer')?.getAttribute('aria-label')).toBe('18 seconds left');
    expect(live(el)).toBe('Your turn. Tap a number.');
  });

  it('turns red under 6 seconds without changing the announcement', () => {
    const { fixture, el } = render({ isMyTurn: true, secondsLeft: 9 });
    fixture.componentRef.setInput('secondsLeft', 4.2);
    fixture.detectChanges();
    expect(el.querySelector('.turn')?.classList).toContain('turn--hurry');
    expect(el.querySelector('.turn__s')?.textContent).toBe('5 seconds, then we pick one for you.');
    expect(live(el)).toBe('Your turn. Tap a number.');
  });

  it('in a Speed room only the last 3 seconds hurry, and they stand out', () => {
    const { fixture, el } = render({ isMyTurn: true, secondsLeft: 8, speed: true });
    expect(el.querySelector('.turn')?.classList).toContain('turn--speed');
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--hurry');
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--last');
    // The clock shows whole seconds, rounded up: 4 is still calm, 3 2 1 are the last three.
    fixture.componentRef.setInput('secondsLeft', 3.4);
    fixture.detectChanges();
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--last');
    fixture.componentRef.setInput('secondsLeft', 2.6);
    fixture.detectChanges();
    expect(el.querySelector('.turn')?.classList).toContain('turn--hurry');
    expect(el.querySelector('.turn')?.classList).toContain('turn--last');
    fixture.componentRef.setInput('secondsLeft', 5.5);
    fixture.detectChanges();
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--hurry');
  });

  it('outside Speed there is no last-seconds styling', () => {
    const { el } = render({ isMyTurn: true, secondsLeft: 2 });
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--speed');
    expect(el.querySelector('.turn')?.classList).not.toContain('turn--last');
  });

  it('shows the number being called while the server confirms it', () => {
    const { el } = render({ isMyTurn: true, secondsLeft: 14, pendingNumber: 9 });
    expect(el.querySelector('.turn__h')?.textContent).toBe('Calling 9…');
    expect(el.querySelector('.turn')?.classList).toContain('turn--you');
  });

  it("shows whose turn it is, with their avatar", () => {
    const { el } = render({ player: player({ displayName: 'Arjun' }), secondsLeft: 22 });
    expect(el.querySelector('.turn')?.classList).toContain('turn--them');
    expect(el.querySelector('.turn__h')?.textContent).toBe("Arjun's turn");
    expect(el.querySelector('app-avatar')).not.toBeNull();
    expect(live(el)).toBe("Arjun's turn.");
  });

  it('says an away player is being auto-called, with no timer', () => {
    const { el } = render({ player: player({ connected: false, away: true }), secondsLeft: 1 });
    expect(el.querySelector('.turn')?.classList).toContain('turn--auto');
    expect(el.querySelector('.turn__h')?.textContent).toBe('Theo is away');
    expect(el.querySelector('.timer')).toBeNull();
    expect(el.querySelector('.avatar__b--away')).not.toBeNull();
  });

  it('keeps the clock running for a dropped player', () => {
    const { el } = render({ player: player({ connected: false }), secondsLeft: 21 });
    expect(el.querySelector('.turn')?.classList).toContain('turn--them');
    expect(el.querySelector('.turn__s')?.textContent).toContain('lost connection');
    expect(el.querySelector('.timer')).not.toBeNull();
    expect(el.querySelector('.avatar__b--recon')).not.toBeNull();
  });

  it('shows the paused state with no countdown', () => {
    const { el } = render({ paused: true, secondsLeft: null });
    expect(el.querySelector('.turn')?.classList).toContain('turn--paused');
    expect(el.querySelector('.pausebadge')).not.toBeNull();
    expect(el.querySelector('.timer')).toBeNull();
    expect(live(el)).toContain('Game paused');
  });

  it('drives the timer ring from the remaining share of the turn', () => {
    const { fixture } = render({ isMyTurn: true, secondsLeft: 15, totalSeconds: 30 });
    expect(fixture.componentInstance.fraction()).toBeCloseTo(0.5, 3);
  });

  it("says a bot's turn with its level", () => {
    const { el } = render({ player: player({ userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'easy' } }), secondsLeft: 20 });
    expect(el.querySelector('.turn__h')?.textContent).toBe("Bot 1's turn");
    expect(el.querySelector('.turn__s')?.textContent).toBe('Easy bot. Wait for its call.');
    expect(live(el)).toBe("Bot 1's turn (easy bot).");
  });
});
