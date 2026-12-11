import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Location } from '@angular/common';
import { Router, provideRouter } from '@angular/router';
import { LeaderboardComponent, percent, rowDetail } from './leaderboard.component';
import { Leaderboard, LeaderboardPeriod, LeaderboardRow, LeaderboardService } from './leaderboard.service';

function row(rank: number, displayName: string, extra: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return { rank, displayName, games: 4, wins: 5 - rank, winRate: 0.5, streak: 0, you: false, ...extra };
}

function board(period: LeaderboardPeriod, rows: LeaderboardRow[], me: LeaderboardRow | null = rows.find((r) => r.you) ?? null): Leaderboard {
  return { period, generatedAt: 1, rows, me };
}

describe('LeaderboardComponent', () => {
  let fixture: ComponentFixture<LeaderboardComponent>;
  let el: HTMLElement;
  let service: jasmine.SpyObj<LeaderboardService>;
  let router: Router;

  async function setup(answers: Partial<Record<LeaderboardPeriod, Leaderboard | Error>>): Promise<void> {
    service = jasmine.createSpyObj<LeaderboardService>('LeaderboardService', ['get']);
    service.get.and.callFake(async (period: LeaderboardPeriod) => {
      const answer = answers[period] ?? board(period, []);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    await TestBed.configureTestingModule({
      imports: [LeaderboardComponent],
      providers: [provideRouter([]), { provide: LeaderboardService, useValue: service }],
    }).compileComponents();
    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(LeaderboardComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const rows = () => Array.from(el.querySelectorAll('.js-row'));
  const tabs = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.js-tab'));

  it('loads all time first and ranks the rows with medals for the top 3', async () => {
    await setup({
      all: board('all', [
        row(1, 'Asha', { wins: 9, games: 12, winRate: 0.75, streak: 3 }),
        row(2, 'Ben', { you: true }),
        row(3, 'Cy'),
        row(4, 'Dev', { wins: 1, games: 1, winRate: 1 }),
      ]),
    });
    expect(service.get).toHaveBeenCalledOnceWith('all');
    expect(rows().length).toBe(4);
    expect(text(rows()[0].querySelector('.lb__n'))).toBe('Asha');
    expect(text(rows()[0].querySelector('.lb__s'))).toBe('12 games · 75% won · 3 in a row');
    expect(text(rows()[0].querySelector('.lb__w'))).toBe('9 wins');
    expect(text(rows()[0].querySelector('.vh'))).toBe('Gold, rank 1');
    expect(rows()[0].querySelector('.lb__rank--1')).not.toBeNull();
    expect(rows()[1].querySelector('.lb__rank--2')).not.toBeNull();
    expect(rows()[2].querySelector('.lb__rank--3')).not.toBeNull();
    expect(rows()[3].querySelector('.lb__rank--n')).not.toBeNull();
    expect(text(rows()[3].querySelector('.vh'))).toBe('Rank 4');
    expect(text(rows()[3].querySelector('.lb__s'))).toBe('1 game · 100% won');
    expect(text(rows()[3].querySelector('.lb__w'))).toBe('1 win');
  });

  it('highlights your own row', async () => {
    await setup({ all: board('all', [row(1, 'Asha'), row(2, 'Ben', { you: true })]) });
    const mine = rows().filter((r) => r.classList.contains('lb__row--you'));
    expect(mine.length).toBe(1);
    expect(text(mine[0].querySelector('.lb__n'))).toBe('Ben You');
    expect(mine[0].getAttribute('aria-current')).toBe('true');
    expect(rows()[0].getAttribute('aria-current')).toBeNull();
  });

  it('shows your place under the list when you are past the rows sent', async () => {
    const me = row(140, 'Ben', { you: true });
    await setup({ all: board('all', [row(1, 'Asha')], me) });
    expect(text(el.querySelector('.lb__gap'))).toBe('Your place');
    expect(rows().length).toBe(2);
    expect(rows()[1].classList).toContain('lb__row--you');
  });

  it('shows the empty state when nobody has played in the period', async () => {
    await setup({ all: board('all', []) });
    expect(text(el.querySelector('.js-empty h2'))).toBe('Play a game to get on the board');
    expect(rows().length).toBe(0);
  });

  it('switches periods with the tabs, and keeps them accessible', async () => {
    await setup({
      all: board('all', [row(1, 'Asha')]),
      week: board('week', [row(1, 'Ben', { you: true })]),
    });
    expect(tabs().map((t) => text(t))).toEqual(['All time', 'This month', 'This week']);
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);

    tabs()[2].click();
    await settle();
    expect(service.get).toHaveBeenCalledWith('week');
    expect(tabs()[2].getAttribute('aria-selected')).toBe('true');
    expect(el.querySelector('[role="tabpanel"]')!.getAttribute('aria-labelledby')).toBe('lb-tab-week');
    expect(text(rows()[0].querySelector('.lb__n'))).toBe('Ben You');

    tabs()[1].click();
    await settle();
    expect(text(el.querySelector('.js-empty p'))).toBe('No finished games in the last 30 days yet.');
  });

  it('moves between tabs with the arrow keys', async () => {
    await setup({});
    const list = el.querySelector('[role="tablist"]')!;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await settle();
    expect(service.get).toHaveBeenCalledWith('week');
    expect(document.activeElement?.id).toBe('lb-tab-week');
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    await settle();
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('ignores a slow answer for a tab the player already left', async () => {
    let finishMonth!: (b: Leaderboard) => void;
    await setup({ all: board('all', [row(1, 'Asha')]) });
    service.get.and.callFake((period: LeaderboardPeriod) =>
      period === 'month' ? new Promise<Leaderboard>((resolve) => (finishMonth = resolve)) : Promise.resolve(board(period, [row(1, 'Weekly')]))
    );
    tabs()[1].click();
    tabs()[2].click();
    await settle();
    finishMonth(board('month', [row(1, 'Late')]));
    await settle();
    expect(text(rows()[0].querySelector('.lb__n'))).toBe('Weekly');
  });

  it('offers a retry when loading fails', async () => {
    await setup({ all: new Error('offline') });
    expect(text(el.querySelector('.js-error'))).toContain('Could not load the leaderboard');
    service.get.and.resolveTo(board('all', [row(1, 'Asha')]));
    el.querySelector<HTMLButtonElement>('.js-retry')!.click();
    await settle();
    expect(el.querySelector('.js-error')).toBeNull();
    expect(rows().length).toBe(1);
  });

  it('goes back to the lobby when opened directly', async () => {
    await setup({});
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    const back = spyOn(TestBed.inject(Location), 'back');
    el.querySelector<HTMLButtonElement>('.js-back')!.click();
    expect(navigate).toHaveBeenCalledWith(['/lobby']);
    expect(back).not.toHaveBeenCalled();
  });
});

describe('leaderboard text', () => {
  it('formats win rates and row details', () => {
    expect(percent(0.6667)).toBe('67%');
    expect(percent(0)).toBe('0%');
    expect(rowDetail(row(1, 'A', { games: 2, winRate: 0.5, streak: 1 }))).toBe('2 games · 50% won');
    expect(rowDetail(row(1, 'A', { games: 3, winRate: 1, streak: 3 }))).toBe('3 games · 100% won · 3 in a row');
  });
});
