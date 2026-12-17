import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Location } from '@angular/common';
import { Router, provideRouter } from '@angular/router';
import { LeaderboardComponent, percent, rowDetail } from './leaderboard.component';
import { Leaderboard, LeaderboardPeriod, LeaderboardRow, LeaderboardService, SeasonBoard, SeasonList } from './leaderboard.service';
import { LeaderboardView } from './leaderboard.component';

function row(rank: number, displayName: string, extra: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return { rank, displayName, games: 4, wins: 5 - rank, winRate: 0.5, streak: 0, you: false, ...extra };
}

function board(period: LeaderboardPeriod, rows: LeaderboardRow[], me: LeaderboardRow | null = rows.find((r) => r.you) ?? null): Leaderboard {
  return { period, generatedAt: 1, rows, me };
}

function seasonBoard(key: string, rows: LeaderboardRow[], current = true): SeasonBoard {
  return { key, label: key, current, minGames: 3, generatedAt: 1, rows, me: rows.find((r) => r.you) ?? null };
}

const LIST: SeasonList = { current: '2026-12', minGames: 3, seasons: [{ key: '2026-11', label: 'Nov 2026' }, { key: '2026-10', label: 'Oct 2026' }] };

describe('LeaderboardComponent', () => {
  let fixture: ComponentFixture<LeaderboardComponent>;
  let el: HTMLElement;
  let service: jasmine.SpyObj<LeaderboardService>;
  let router: Router;

  /**
   * Opens the page on its default tab (This season); `startOn` then clicks
   * another tab, so the rolling-period tests read as they always did.
   */
  async function setup(
    answers: Partial<Record<LeaderboardPeriod, Leaderboard | Error>>,
    options: { startOn?: LeaderboardView; seasons?: Record<string, SeasonBoard | Error>; list?: SeasonList | Error } = {}
  ): Promise<void> {
    const { startOn = 'all', seasons = {}, list = LIST } = options;
    service = jasmine.createSpyObj<LeaderboardService>('LeaderboardService', ['get', 'season', 'seasons']);
    service.get.and.callFake(async (period: LeaderboardPeriod) => {
      const answer = answers[period] ?? board(period, []);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    service.season.and.callFake(async (key: string | null) => {
      const answer = seasons[key ?? ''] ?? seasonBoard(key ?? '2026-12', [], key === null);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    service.seasons.and.callFake(async () => {
      if (list instanceof Error) throw list;
      return list;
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
    if (startOn !== 'season') {
      tabs().find((t) => t.id === `lb-tab-${startOn}`)!.click();
      await settle();
      service.get.calls.reset();
    }
  }

  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const rows = () => Array.from(el.querySelectorAll('.js-row'));
  const tabs = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.js-tab'));

  it('ranks the rows with medals for the top 3', async () => {
    await setup({
      all: board('all', [
        row(1, 'Asha', { wins: 9, games: 12, winRate: 0.75, streak: 3 }),
        row(2, 'Ben', { you: true }),
        row(3, 'Cy'),
        row(4, 'Dev', { wins: 1, games: 1, winRate: 1 }),
      ]),
    });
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
    expect(tabs().map((t) => text(t))).toEqual(['This season', 'All time', 'This month', 'This week']);
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false']);
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1]);

    tabs()[3].click();
    await settle();
    expect(service.get).toHaveBeenCalledWith('week');
    expect(tabs()[3].getAttribute('aria-selected')).toBe('true');
    expect(el.querySelector('[role="tabpanel"]')!.getAttribute('aria-labelledby')).toBe('lb-tab-week');
    expect(text(rows()[0].querySelector('.lb__n'))).toBe('Ben You');

    tabs()[2].click();
    await settle();
    expect(text(el.querySelector('.js-empty p'))).toBe('No finished games in the last 30 days yet.');
  });

  it('moves between tabs with the arrow keys', async () => {
    await setup({}, { startOn: 'season' });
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
    tabs()[2].click();
    tabs()[3].click();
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

describe('LeaderboardComponent seasons', () => {
  let fixture: ComponentFixture<LeaderboardComponent>;
  let el: HTMLElement;
  let service: jasmine.SpyObj<LeaderboardService>;

  async function open(options: { current?: SeasonBoard | Error; past?: Record<string, SeasonBoard>; list?: SeasonList | Error } = {}): Promise<void> {
    service = jasmine.createSpyObj<LeaderboardService>('LeaderboardService', ['get', 'season', 'seasons']);
    service.get.and.resolveTo(board('all', []));
    service.season.and.callFake(async (key: string | null) => {
      const answer = key === null || key === '2026-12' ? (options.current ?? seasonBoard('2026-12', [])) : options.past?.[key];
      if (answer instanceof Error) throw answer;
      return answer ?? seasonBoard(key ?? '2026-12', [], false);
    });
    service.seasons.and.callFake(async () => {
      if (options.list instanceof Error) throw options.list;
      return options.list ?? LIST;
    });
    await TestBed.configureTestingModule({ imports: [LeaderboardComponent], providers: [provideRouter([]), { provide: LeaderboardService, useValue: service }] }).compileComponents();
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
  const select = () => el.querySelector<HTMLSelectElement>('.js-season')!;
  async function choose(value: string): Promise<void> {
    select().value = value;
    select().dispatchEvent(new Event('change'));
    await settle();
  }

  it('opens on This season, the default, and asks only for the season', async () => {
    await open({ current: seasonBoard('2026-12', [row(1, 'Asha', { you: true })]) });
    expect(el.querySelector('#lb-tab-season')!.getAttribute('aria-selected')).toBe('true');
    expect(service.season).toHaveBeenCalled();
    expect(service.get).not.toHaveBeenCalled();
    expect(rows().length).toBe(1);
  });

  it('shows a player below the minimum games as not ranked, with no medal', async () => {
    await open({ current: seasonBoard('2026-12', [row(1, 'Asha', { games: 5 }), row(0, 'Newbie', { games: 2, wins: 2, winRate: 1 })]) });
    expect(rows()[1].querySelector('.lb__rank')!.textContent!.trim()).toBe('–');
    expect(rows()[1].classList).not.toContain('lb__row--medal');
    expect(rows()[1].classList).toContain('lb__row--unranked');
    expect(text(rows()[1].querySelector('.vh'))).toBe('Not ranked yet');
    expect(text(rows()[0].querySelector('.vh'))).toBe('Gold, rank 1');
  });

  it('offers the running season and the past ones in the picker, named by Intl', async () => {
    await open();
    const options = Array.from(select().options).map((o) => [o.value, text(o)]);
    expect(options).toEqual([
      ['', 'This season · December 2026'],
      ['2026-11', 'November 2026'],
      ['2026-10', 'October 2026'],
    ]);
  });

  it('shows a past season read-only: its final standings, with a note saying so', async () => {
    await open({ past: { '2026-11': seasonBoard('2026-11', [row(1, 'Asha'), row(2, 'Ben', { you: true })], false) } });
    expect(text(el.querySelector('.js-season-note'))).toContain('A season is one calendar month');
    await choose('2026-11');
    expect(service.season).toHaveBeenCalledWith('2026-11', '2026-12');
    expect(rows().length).toBe(2);
    expect(text(el.querySelector('.js-season-note'))).toBe('Final standings for November 2026. You needed 3 games to be ranked.');
    // Nothing on a past row can be changed: it only links to a profile.
    expect(el.querySelectorAll('.lb__card button, .lb__card input').length).toBe(0);
    await choose('');
    expect(text(el.querySelector('.js-season-note'))).toContain('A season is one calendar month');
  });

  it('says so when a season has no games', async () => {
    await open({ current: seasonBoard('2026-12', []) });
    expect(text(el.querySelector('.js-empty p'))).toContain('No finished games this month yet');
    await choose('2026-10');
    expect(text(el.querySelector('.js-empty p'))).toBe('No games were played that month.');
  });

  it('keeps the running season working when the list of past seasons fails', async () => {
    await open({ list: new Error('down'), current: seasonBoard('2026-12', [row(1, 'Asha')]) });
    expect(rows().length).toBe(1);
    expect(select().options.length).toBe(1);
  });

  it('offers a retry when the season fails to load', async () => {
    await open({ current: new Error('offline') });
    expect(text(el.querySelector('.js-error'))).toContain('Could not load the leaderboard');
    service.season.and.resolveTo(seasonBoard('2026-12', [row(1, 'Asha')]));
    el.querySelector<HTMLButtonElement>('.js-retry')!.click();
    await settle();
    expect(rows().length).toBe(1);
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
