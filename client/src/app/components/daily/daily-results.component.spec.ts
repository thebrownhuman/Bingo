import { TestBed } from '@angular/core/testing';
import { DailyBoard, DailyBoardRow, DailyService } from '../../core/daily';
import { ToastService } from '../../ui/toast.service';
import { DailyResultsComponent } from './daily-results.component';

const row = (rank: number | null, displayName: string, outcome: DailyBoardRow['outcome'], calls: number | null, you = false): DailyBoardRow => ({
  rank, displayName, outcome, calls, finishedAt: 1, you,
});

describe('DailyResultsComponent', () => {
  let boards: Record<string, DailyBoard>;
  let toasts: string[];

  beforeEach(() => {
    const me = row(2, 'Maya', 'won', 18, true);
    boards = {
      all: { day: '2026-12-13', number: 42, scope: 'all', players: 3, winners: 2, rows: [row(1, 'Ann', 'won', 15), me, row(null, 'Ben', 'lost', 25)], me },
      friends: { day: '2026-12-13', number: 42, scope: 'friends', players: 1, winners: 1, rows: [me], me },
    };
    toasts = [];
    TestBed.configureTestingModule({
      imports: [DailyResultsComponent],
      providers: [
        {
          provide: DailyService,
          useValue: {
            board: (_day: string, scope: string) => Promise.resolve(boards[scope]),
            status: () => Promise.resolve({ streak: { current: 5, best: 5, lastDay: '2026-12-13' } }),
          },
        },
        { provide: ToastService, useValue: { show: (t: string) => toasts.push(t) } },
      ],
    });
  });

  async function render(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(DailyResultsComponent);
    fixture.componentRef.setInput('daily', { day: '2026-12-13', number: 42, ranked: true });
    fixture.componentRef.setInput('won', true);
    fixture.componentRef.setInput('calls', 18);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, el, text };
  }

  it('shows my result, rank and the board', async () => {
    const { el, text } = await render();
    expect(text('.js-daily-you')).toBe('You won in 18 calls');
    expect(text('.js-daily-rank')).toBe('#2 of 2 winners today');
    const rows = [...el.querySelectorAll('.js-daily-board li')].map((li) => [...li.children].map((c) => c.textContent?.trim()).join(' | '));
    expect(rows).toEqual(['1 | Ann | Won in 15', '2 | MayaYou | Won in 18', '– | Ben | Lost']);
  });

  it('switches to the Friends board', async () => {
    const { el, fixture } = await render();
    (el.querySelector('.js-scope-friends') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelectorAll('.js-daily-board li').length).toBe(1);
    expect(el.querySelector('.js-scope-friends')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('copies the share line with the streak', async () => {
    const writeText = jasmine.createSpy('writeText').and.resolveTo();
    spyOnProperty(navigator, 'clipboard', 'get').and.returnValue({ writeText } as unknown as Clipboard);
    const { el, fixture } = await render();
    (el.querySelector('.js-daily-share') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith('Bingo Daily #42: won in 18 calls 🔥5');
    expect(toasts).toEqual(['Result copied']);
  });

  it('marks practice and has no share or tabs for a guest', async () => {
    const { el, text } = await render({ daily: { day: '2026-12-13', number: 42, ranked: false }, guest: true });
    expect(text('#dres-h')).toBe('Daily #42 · Practice');
    expect(text('.js-daily-rank')).toBe('Guest games are practice: sign in to make the board.');
    expect(el.querySelector('.js-daily-share')).toBeNull();
    expect(el.querySelector('.js-scope-friends')).toBeNull();
    expect(el.querySelector('.js-daily-practice')).toBeNull();
  });
});
