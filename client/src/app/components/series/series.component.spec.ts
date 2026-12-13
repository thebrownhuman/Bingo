import { TestBed } from '@angular/core/testing';
import { PublicSeries, PublicSeriesScore } from '../../core/models';
import { AppDialog } from '../../ui/app-dialog.service';
import {
  SeriesChipComponent,
  SeriesDialogComponent,
  SeriesTableComponent,
  canChangeSeries,
  seriesChipText,
  seriesLabel,
  seriesSettingOf,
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

  it('writes the chip text from the two leaders', () => {
    expect(seriesChipText(bo5(3, [row('a', 'Ann', 2), row('b', 'Ben', 1), row('c', 'Cara', 0)]))).toBe('Bo5 · Ann 2 – Ben 1');
    expect(seriesChipText(bo5(0, []))).toBe('Bo5');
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

describe('SeriesChipComponent', () => {
  let dialogs: jasmine.SpyObj<AppDialog>;

  beforeEach(() => {
    dialogs = jasmine.createSpyObj<AppDialog>('AppDialog', ['open']);
    TestBed.configureTestingModule({ imports: [SeriesChipComponent], providers: [{ provide: AppDialog, useValue: dialogs }] });
  });

  function render(series: PublicSeries, meId: string | null = null) {
    const fixture = TestBed.createComponent(SeriesChipComponent);
    fixture.componentRef.setInput('series', series);
    fixture.componentRef.setInput('meId', meId);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.js-series-chip') as HTMLButtonElement;
  }

  it('shows the format and the two leaders, with the full score as its label', () => {
    const chip = render(bo5(3, [row('a', 'Ann', 2), row('b', 'Ben', 1), row('c', 'Cara', 0)]), 'c');
    expect(chip.textContent!.replace(/\s+/g, ' ').trim()).toBe('Bo5 · Ann 2 – Ben 1');
    expect(chip.getAttribute('aria-label')).toBe('Best of 5 series, first to 3 wins. Ann 2, Ben 1, You 0. Show the series table.');
    expect(chip.querySelector('svg')).toBeNull();
  });

  it('wears the crown once the series is won', () => {
    const chip = render(bo5(3, [row('a', 'Ann', 3)], ['a']));
    expect(chip.classList).toContain('is-won');
    expect(chip.querySelector('svg')).not.toBeNull();
  });

  it('opens the full table', () => {
    const chip = render(bo5(1, [row('a', 'Ann', 1)]), 'a');
    chip.click();
    expect(dialogs.open).toHaveBeenCalledOnceWith(SeriesDialogComponent, jasmine.objectContaining({ data: jasmine.objectContaining({ meId: 'a' }) }));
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
    expect(rows[1].querySelector('td')!.textContent!.trim()).toBe('1');
  });
});
