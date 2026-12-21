import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { CallRecord, PublicPlayer } from '../../core/models';
import { HowItEndedComponent, HowItEndedData, REPLAY_FRAME_MS } from './how-it-ended.component';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const player = (userId: string, displayName: string): PublicPlayer => ({
  userId,
  displayName,
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
});

/** Me ('me') and Ann take turns; call 4 was auto-called for Ann; Ann wins on call 6. */
const calls: CallRecord[] = [1, 2, 3, 4, 20, 5].map((number, i) => ({
  number,
  byUserId: i % 2 === 0 ? 'me' : 'ann',
  auto: i === 3,
  at: i,
}));

describe('HowItEndedComponent', () => {
  let fixture: ComponentFixture<HowItEndedComponent>;
  let el: HTMLElement;

  function render(over: Partial<HowItEndedData> = {}) {
    const data: HowItEndedData = {
      players: [player('me', 'Me'), player('ann', 'Ann <b>')],
      calls,
      winnerUserIds: ['ann'],
      meId: 'me',
      replay: { initialLayout: IDENTITY },
      yourLayout: IDENTITY,
      ...over,
    };
    TestBed.configureTestingModule({
      imports: [HowItEndedComponent],
      providers: [
        { provide: DialogRef, useValue: jasmine.createSpyObj<DialogRef<unknown>>('DialogRef', ['close'], { config: {} }) },
        { provide: DIALOG_DATA, useValue: data },
      ],
    });
    fixture = TestBed.createComponent(HowItEndedComponent);
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const click = (sel: string) => {
    (el.querySelector(sel) as HTMLButtonElement).click();
    fixture.detectChanges();
  };
  const key = (k: string) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    fixture.detectChanges();
  };
  const hits = () => [...el.querySelectorAll('.board .cell.is-hit')].map((c) => Number(c.textContent));

  it('starts on the board as it began, with nothing marked and Previous disabled', () => {
    render();
    expect(text('.js-step')).toBe('Your board at the start');
    expect(hits()).toEqual([]);
    expect((el.querySelector('.js-prev') as HTMLButtonElement).disabled).toBeTrue();
    expect(el.querySelector('.board')!.getAttribute('aria-label')).toBe('Your board: 0 of 5 lines. Nothing marked yet.');
  });

  it('a pattern game reads out cells of the pattern, not lines', () => {
    render({ pattern: 'corners' });
    click('.js-next');
    expect(text('[aria-live]')).toContain('1 of 4 cells');
    expect(text('[aria-live]')).not.toContain('lines');
  });

  it('the keyboard focus ring wins over the pattern outline', () => {
    const button = document.createElement('button');
    button.className = 'cell is-pat';
    document.body.append(button);
    expect(getComputedStyle(button).outlineStyle).toBe('dashed');
    button.focus({ focusVisible: true } as FocusOptions);
    // Headless Chrome may run the page unfocused; then there is no ring to compare.
    if (button.matches(':focus-visible')) expect(getComputedStyle(button).outlineStyle).toBe('solid');
    button.remove();
  });

  it('steps through the calls: marks, who called, auto-calls, and the line as it forms', () => {
    render();
    click('.js-next');
    expect(text('.js-step')).toBe('Call 1 of 6');
    expect(text('.js-call')).toBe('1 by you');
    expect(hits()).toEqual([1]);
    expect(el.querySelector('.cell.is-latest')!.textContent!.trim()).toBe('1');

    click('.js-next');
    click('.js-next');
    click('.js-next');
    // Names are escaped, never markup.
    expect(text('.js-call')).toBe('4, auto-called for Ann <b>');
    expect(text('.js-lines')).toBe('0 of 5 lines');

    click('.js-next');
    click('.js-next');
    expect(text('.js-step')).toBe('Call 6 of 6');
    expect(text('.js-lines')).toBe('1 of 5 lines');
    expect(el.querySelector('.js-new-line')).not.toBeNull();
    expect(el.querySelectorAll('.strikes line').length).toBe(1);
    expect((el.querySelector('.js-next') as HTMLButtonElement).disabled).toBeTrue();
  });

  it('the last step names the winner and the last call', () => {
    render();
    key('End');
    expect(text('.js-end')).toBe('Ann <b> got BINGO. Last call: 5.');
    expect(el.querySelector('[aria-live]')!.textContent).toContain('Ann <b> got BINGO.');
  });

  describe('teams', () => {
    const teamed = [
      { ...player('me', 'Me'), team: 'red' as const },
      { ...player('ann', 'Ann <b>'), team: 'blue' as const },
      { ...player('cat', 'Cat'), team: 'red' as const },
    ];

    it("names the teammate who got BINGO for my team; my own board didn't", () => {
      render({ players: teamed, winnerUserIds: ['me', 'cat'], finisherUserIds: ['cat'] });
      key('End');
      expect(text('.js-end')).toBe('Cat got BINGO for the Red team. Last call: 5.');
      // My board never finished: no "Nice game" for it.
      expect(el.textContent).not.toContain('Nice game');
    });

    it('calls both teams finishing a draw', () => {
      render({ players: teamed, winnerUserIds: ['me', 'ann', 'cat'], finisherUserIds: ['cat', 'ann'] });
      key('End');
      expect(text('.js-end')).toBe('Cat & Ann <b> got BINGO on the same call: a draw. Last call: 5.');
    });

    it('names the last player left when everyone else quit (no teams)', () => {
      render({ winnerUserIds: ['ann'], finisherUserIds: [] });
      key('End');
      expect(text('.js-end')).toBe('Ann <b> was the last player left.');
    });

    it('says when the other team left', () => {
      render({ players: teamed, winnerUserIds: ['me', 'cat'], finisherUserIds: [] });
      key('End');
      expect(text('.js-end')).toBe('The Blue team left, so Red wins.');
    });
  });

  it('arrow keys step, Home and End jump, and the scrubber seeks', () => {
    render();
    key('ArrowRight');
    key('ArrowRight');
    expect(text('.js-step')).toBe('Call 2 of 6');
    key('ArrowLeft');
    expect(text('.js-step')).toBe('Call 1 of 6');
    key('End');
    expect(text('.js-step')).toBe('Call 6 of 6');
    key('Home');
    expect(text('.js-step')).toBe('Your board at the start');

    const scrub = el.querySelector('.js-scrub') as HTMLInputElement;
    expect(scrub.max).toBe('6');
    scrub.value = '3';
    scrub.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(text('.js-step')).toBe('Call 3 of 6');
    expect(hits()).toEqual([1, 2, 3]);
    expect(scrub.getAttribute('aria-valuetext')).toBe('Call 3 of 6');
  });

  it('play moves one call per frame and stops at the end; pause stops it', fakeAsync(() => {
    render();
    click('.js-play');
    expect(el.querySelector('.js-play')!.getAttribute('aria-pressed')).toBe('true');
    tick(REPLAY_FRAME_MS * 2);
    fixture.detectChanges();
    expect(text('.js-step')).toBe('Call 2 of 6');
    click('.js-play');
    tick(REPLAY_FRAME_MS * 3);
    fixture.detectChanges();
    expect(text('.js-step')).toBe('Call 2 of 6');

    click('.js-play');
    tick(REPLAY_FRAME_MS * 10);
    fixture.detectChanges();
    expect(text('.js-step')).toBe('Call 6 of 6');
    expect(el.querySelector('.js-play')!.getAttribute('aria-pressed')).toBe('false');
  }));

  it('shows the final board from the first frame', () => {
    const final = [...IDENTITY].reverse();
    render({ replay: { initialLayout: final }, yourLayout: final });
    const cells = () => [...el.querySelectorAll('.board .cell')].map((c) => Number(c.textContent));
    expect(cells()).toEqual(final);
    key('End');
    expect(cells()).toEqual(final);
  });

  it('a board a swap finished: four lines until the call that ended it, BINGO only then', () => {
    // On this final board calls 17 and 18 make five lines; the game ended on call 21 (mine, 19).
    const won = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21, 17, 22, 23, 19].map((number, i) => ({
      number,
      byUserId: i % 2 === 0 ? 'me' : 'ann',
      auto: false,
      at: i,
    }));
    render({ calls: won, winnerUserIds: ['me'] });
    for (let k = 1; k < won.length; k++) {
      key('ArrowRight');
      expect(el.querySelectorAll('.letter.is-on').length).withContext(`call ${k}`).toBeLessThan(5);
      expect(text('.js-lines')).not.toBe('5 of 5 lines');
      expect(el.querySelector('.js-end')).toBeNull();
    }
    key('ArrowRight');
    expect(text('.js-step')).toBe('Call 21 of 21');
    expect(text('.js-lines')).toContain('5 of 5 lines');
    expect(text('.js-end')).toBe('You got BINGO. Last call: 19.');
    expect(text('.js-coach')).toBe('Nice game: none of your calls missed a line you could have finished.');
    expect(el.textContent).not.toMatch(/swap/i);
  });

  it('shows coach tips from my own calls', () => {
    render();
    // Call 5 (mine) was 20, while 5 would have finished row 1.
    expect(text('.js-coach')).toContain('On call 5 you called 20. 5 would have completed a line.');
    expect(el.querySelectorAll('.js-coach li').length).toBeLessThanOrEqual(3);
  });

  it('with no history from the server, replays the final board', () => {
    render({ replay: null });
    key('End');
    expect(text('.js-lines')).toBe('1 of 5 lines');
  });

  it('replays a 6x6 board: six rows of six, six letters, lines out of six', () => {
    const six = Array.from({ length: 36 }, (_, i) => i + 1);
    const sixCalls: CallRecord[] = [1, 2, 3, 4, 5, 6].map((number, i) => ({ number, byUserId: i % 2 ? 'ann' : 'me', auto: false, at: i }));
    render({ replay: { initialLayout: six }, yourLayout: six, calls: sixCalls });
    expect(el.querySelectorAll('.board .cell').length).toBe(36);
    expect(el.querySelector('.board')!.classList).toContain('board--6');
    expect(el.querySelector('.strikes')!.getAttribute('viewBox')).toBe('0 0 6 6');
    expect([...el.querySelectorAll('.letter')].map((l) => l.textContent).join('')).toBe('BINGO!');
    key('End');
    expect(text('.js-lines')).toBe('1 of 6 lines');
    expect(el.querySelectorAll('.strikes line').length).toBe(1);
  });
});

describe('HowItEndedButtonComponent', () => {
  it('shows once there were calls and opens the replay with my data; closes it when the screen goes', async () => {
    const { HowItEndedButtonComponent } = await import('./how-it-ended-button.component');
    const { AppDialog } = await import('../../ui/app-dialog.service');
    const close = jasmine.createSpy('close');
    const open = jasmine.createSpy('open').and.returnValue({ close });
    TestBed.configureTestingModule({ imports: [HowItEndedButtonComponent], providers: [{ provide: AppDialog, useValue: { open } }] });
    const fixture = TestBed.createComponent(HowItEndedButtonComponent);
    fixture.componentRef.setInput('players', [player('me', 'Me')]);
    fixture.componentRef.setInput('meId', 'me');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.js-how')).toBeNull();

    const replay = { initialLayout: IDENTITY };
    fixture.componentRef.setInput('calls', calls);
    fixture.componentRef.setInput('replay', replay);
    fixture.componentRef.setInput('finisherUserIds', ['ann']);
    fixture.detectChanges();
    (el.querySelector('.js-how') as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.calls.mostRecent().args[0]).toBe(HowItEndedComponent);
    expect(open.calls.mostRecent().args[1].data).toEqual(jasmine.objectContaining({ calls, replay, meId: 'me', finisherUserIds: ['ann'] }));
    fixture.destroy();
    expect(close).toHaveBeenCalled();
  });
});

describe('HowItEndedComponent: a game resumed after a server restart', () => {
  it('starts where the game resumed, with those calls marked, and says so', () => {
    TestBed.configureTestingModule({
      imports: [HowItEndedComponent],
      providers: [
        { provide: DialogRef, useValue: jasmine.createSpyObj<DialogRef<unknown>>('DialogRef', ['close'], { config: {} }) },
        {
          provide: DIALOG_DATA,
          useValue: {
            players: [player('me', 'Me'), player('ann', 'Ann')],
            calls,
            winnerUserIds: ['ann'],
            meId: 'me',
            replay: { initialLayout: IDENTITY, fromCalls: 2 },
            yourLayout: IDENTITY,
          } satisfies HowItEndedData,
        },
      ],
    });
    const fixture = TestBed.createComponent(HowItEndedComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(text('.js-resumed')).toBe('Replay starts where the game resumed after a server update.');
    expect(text('.js-step')).toBe('Resumed after call 2');
    expect(text('.js-call')).toBe('2 calls already made');
    expect([...el.querySelectorAll('.board .cell.is-hit')].map((c) => Number(c.textContent))).toEqual([1, 2]);
    expect((el.querySelector('.js-prev') as HTMLButtonElement).disabled).toBeTrue();
    expect((el.querySelector('.js-scrub') as HTMLInputElement).max).toBe('4');
    (el.querySelector('.js-next') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(text('.js-step')).toBe('Call 3 of 6');
  });
});
