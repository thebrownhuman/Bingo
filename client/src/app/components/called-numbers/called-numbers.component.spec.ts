import { TestBed } from '@angular/core/testing';
import { CallRecord, PublicPlayer } from '../../core/models';
import { CalledNumbersComponent, describeCall } from './called-numbers.component';

const players: PublicPlayer[] = [
  { userId: 'me', displayName: 'Maya', role: 'player', ready: true, connected: true, away: false, linesCompleted: 0, quit: false },
  { userId: 'u2', displayName: 'Lena', role: 'player', ready: true, connected: true, away: false, linesCompleted: 0, quit: false },
  { userId: 'u3', displayName: 'Theo', role: 'player', ready: true, connected: false, away: true, linesCompleted: 0, quit: false },
];

const call = (number: number, byUserId: string, auto = false): CallRecord => ({ number, byUserId, auto, at: number * 1000 });

describe('CalledNumbersComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [CalledNumbersComponent] }));

  function render(calls: CallRecord[]) {
    const fixture = TestBed.createComponent(CalledNumbersComponent);
    fixture.componentRef.setInput('calls', calls);
    fixture.componentRef.setInput('players', players);
    fixture.componentRef.setInput('meId', 'me');
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the latest ball, who called it, earlier calls newest first and the count', () => {
    const { el } = render([call(4, 'me'), call(17, 'u3', true), call(9, 'u2')]);
    expect(el.querySelector('.ball')?.textContent?.trim()).toBe('9');
    expect(el.querySelector('.called__by')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('9 called by Lena');
    const hist = Array.from(el.querySelectorAll('.hist li'));
    expect(hist.map((li) => li.textContent?.trim())).toEqual(['17', '4']);
    expect(hist[0].classList).toContain('is-auto');
    expect(el.querySelector('.called__n')?.getAttribute('aria-label')).toBe('3 of 25 called. Show all calls');
  });

  it('marks an auto call with the gold ball and "auto-called for"', () => {
    const { el } = render([call(16, 'u3', true)]);
    expect(el.querySelector('.ball')?.classList).toContain('ball--auto');
    expect(el.querySelector('.called__by')?.textContent).toContain('auto-called for Theo');
  });

  it('announces the latest call politely', () => {
    const { el } = render([call(12, 'me')]);
    expect(el.querySelector('[aria-live="polite"]')?.textContent).toContain('12 called by you. 1 of 25 called.');
  });

  it('handles the empty state', () => {
    const { el } = render([]);
    expect(el.querySelector('.ball--empty')).not.toBeNull();
    expect(el.querySelector('.hist')).toBeNull();
    expect(el.textContent).toContain('No numbers called yet');
  });

  it('asks for the full history from the count and the All calls button', () => {
    const { fixture, el } = render([call(3, 'u2')]);
    const spy = jasmine.createSpy('showAll');
    fixture.componentInstance.showAll.subscribe(spy);
    (el.querySelector('.called__n') as HTMLButtonElement).click();
    (el.querySelector('.game__calls-all') as HTMLButtonElement).click();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('describes calls by a player who left', () => {
    expect(describeCall(call(5, 'gone'), players, 'me')).toBe('5 called by a player who left');
  });

  it('tags calls by a bot with its level', () => {
    const withBot = [...players, { ...players[1], userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'hard' as const } }];
    expect(describeCall(call(7, 'bot-1'), withBot, 'me')).toBe('7 called by Bot 1 (hard bot)');
  });
});
