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

  it('replays a swapped board exactly', () => {
    // Cells 4 and 24 start swapped (row 1 reads 1 2 3 4 25); the swap back comes after call 5.
    const start = [...IDENTITY];
    [start[4], start[24]] = [start[24], start[4]];
    render({ replay: { initialLayout: start, moves: [{ a: 4, b: 24, afterCalls: 5 }] } });
    key('ArrowRight');
    expect(el.querySelectorAll('.board .cell')[4].textContent!.trim()).toBe('25');
    key('End');
    expect(el.querySelectorAll('.board .cell')[4].textContent!.trim()).toBe('5');
    expect(text('.js-lines')).toBe('1 of 5 lines');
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
    fixture.detectChanges();
    (el.querySelector('.js-how') as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.calls.mostRecent().args[0]).toBe(HowItEndedComponent);
    expect(open.calls.mostRecent().args[1].data).toEqual(jasmine.objectContaining({ calls, replay, meId: 'me' }));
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
