import { TestBed } from '@angular/core/testing';
import { PublicPlayer, PublicSeries, PublicSeriesScore } from '../../core/models';
import {
  SeriesTableComponent,
  canChangeSeries,
  seriesGameLine,
  seriesLabel,
  seriesSettingOf,
  seriesStandings,
  seriesWinLine,
} from './series.component';

const row = (userId: string, displayName: string, points: number, over: Partial<PublicSeriesScore> = {}): PublicSeriesScore => ({
  userId,
  displayName,
  points,
  left: false,
  guest: false,
  bot: false,
  ...over,
});

const bo5 = (games: number, scores: PublicSeriesScore[], championUserIds: string[] = []): PublicSeries => ({ bestOf: 5, target: 3, games, scores, championUserIds });

describe('series helpers', () => {
  it('maps the series to the host setting', () => {
    expect(seriesSettingOf(null)).toBe('off');
    expect(seriesSettingOf(undefined)).toBe('off');
    expect(seriesSettingOf({ ...bo5(0, []), bestOf: 3, target: 2 })).toBe('bo3');
    expect(seriesSettingOf(bo5(0, []))).toBe('bo5');
  });

  it('lets the series change only between series', () => {
    expect(canChangeSeries(null)).toBeTrue();
    expect(canChangeSeries(bo5(0, []))).toBeTrue();
    expect(canChangeSeries(bo5(1, [row('a', 'Ann', 1)]))).toBeFalse();
    expect(canChangeSeries(bo5(3, [row('a', 'Ann', 3)], ['a']))).toBeTrue();
  });

  it('says which game of the series just ended, without the score', () => {
    expect(seriesGameLine(bo5(1, [row('a', 'Ann', 1)]))).toBe('Game 1 of 5');
    expect(seriesGameLine(bo5(4, [row('a', 'Ann', 2)]))).toBe('Game 4 of 5');
    // More players can stretch a best of 3 past three games.
    expect(seriesGameLine({ ...bo5(4, []), bestOf: 3, target: 2 })).toBe('Game 4 · best of 3');
  });

  it('sorts the standings: most games won first, people who left after the rest on a tie', () => {
    const s = bo5(5, [row('c', 'Cara', 0), row('d', 'Dev', 1, { left: true }), row('a', 'Ann', 3), row('b', 'Ben', 1)], ['a']);
    expect(seriesStandings(s).map((r) => r.userId)).toEqual(['a', 'b', 'd', 'c']);
  });

  it('says who won and by how much', () => {
    const won = bo5(4, [row('a', 'Ann', 3), row('b', 'Ben', 1)], ['a']);
    expect(seriesWinLine(won, 'b')).toBe('Ann wins the series 3–1');
    expect(seriesWinLine(won, 'a')).toBe('You win the series 3–1');
    expect(seriesWinLine(bo5(2, [row('a', 'Ann', 2)]), 'a')).toBe('');
    expect(seriesWinLine(null, 'a')).toBe('');
  });

  it('names co-champions together', () => {
    const shared = { bestOf: 3 as const, target: 2, games: 2, scores: [row('a', 'Ann', 2), row('b', 'Ben', 2), row('c', 'Cara', 0)], championUserIds: ['a', 'b'] };
    expect(seriesWinLine(shared, 'b')).toBe('You and Ann share the series 2–0');
    expect(seriesWinLine({ ...shared, scores: shared.scores.slice(0, 2) }, null)).toBe('Ann and Ben share the series 2–2');
  });

  it('reads the whole score for screen readers', () => {
    const s = bo5(3, [row('a', 'Ann', 2), row('b', 'Ben', 1, { left: true }), row('me', 'Mo', 0)]);
    expect(seriesLabel(s, 'me')).toBe('Best of 5 series, first to 3 wins. Ann 2, Ben 1 (left), You 0.');
    expect(seriesLabel(bo5(0, []), 'me')).toBe('Best of 5 series, first to 3 wins. No games yet.');
    expect(seriesLabel(bo5(4, [row('a', 'Ann', 3), row('b', 'Ben', 1)], ['a']), 'b')).toContain('Ann wins the series 3 to 1.');
  });
});

describe('SeriesTableComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [SeriesTableComponent] }));

  it('lists everyone points first with a caption, crowns champions and greys out leavers', () => {
    const fixture = TestBed.createComponent(SeriesTableComponent);
    fixture.componentRef.setInput('series', bo5(4, [row('a', 'Ann', 3), row('b', 'Ben', 1, { left: true })], ['a']));
    fixture.componentRef.setInput('meId', 'b');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('caption')?.textContent).toBe('Best of 5 series score, first to 3 wins');
    const rows = Array.from(el.querySelectorAll('.js-series-row'));
    expect(rows.map((r) => r.querySelector('th')!.getAttribute('scope'))).toEqual(['row', 'row']);
    expect(rows[0].querySelector('.js-champ')?.textContent?.trim()).toBe('Champion');
    expect(rows[1].classList).toContain('is-left');
    expect(rows[1].querySelector('th')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Ben You left');
    expect(rows[1].querySelector('td')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('1 win');
    expect(rows[0].querySelector('td')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('3 wins');
  });

  it('lists the rows most games won first, whatever order they came in', () => {
    const fixture = TestBed.createComponent(SeriesTableComponent);
    fixture.componentRef.setInput('series', bo5(4, [row('b', 'Ben', 1), row('c', 'Cara', 0), row('a', 'Ann', 3)], ['a']));
    fixture.detectChanges();
    const names = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.js-series-row .sr-table__n')).map((n) => n.textContent);
    expect(names).toEqual(['Ann', 'Ben', 'Cara']);
  });

  it('shows each row its team in a teams room', () => {
    const fixture = TestBed.createComponent(SeriesTableComponent);
    fixture.componentRef.setInput('series', bo5(3, [row('a', 'Ann', 3), row('b', 'Ben', 0), row('c', 'Cara', 3)], ['a', 'c']));
    fixture.componentRef.setInput('players', [teamPlayer('a', 'red'), teamPlayer('b', 'blue'), teamPlayer('c', 'red')]);
    fixture.detectChanges();
    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.js-series-row'));
    expect(rows.map((r) => r.querySelector('.js-team-chip')?.textContent)).toEqual(['Red', 'Red', 'Blue']);
  });
});

function teamPlayer(userId: string, team: 'red' | 'blue'): PublicPlayer {
  return { userId, displayName: userId, role: 'player', ready: true, connected: true, away: false, linesCompleted: 0, quit: false, team };
}

describe('seriesWinLine in teams', () => {
  const series = bo5(3, [row('a', 'Ann', 3), row('b', 'Ben', 0), row('c', 'Cara', 3), row('d', 'Dev', 0)], ['a', 'c']);

  it('names the team when every champion is on it', () => {
    const players = [teamPlayer('a', 'red'), teamPlayer('b', 'blue'), teamPlayer('c', 'red'), teamPlayer('d', 'blue')];
    expect(seriesWinLine(series, 'b', players)).toBe('Red team wins the series 3–0');
  });

  it('names the players when the champions are on different teams, or teams are off', () => {
    const split = [teamPlayer('a', 'red'), teamPlayer('c', 'blue')];
    expect(seriesWinLine(series, null, split)).toBe('Ann and Cara share the series 3–0');
    expect(seriesWinLine(series, null)).toBe('Ann and Cara share the series 3–0');
  });
});
