import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BurstSize, ConfettiService } from '../../core/confetti.service';
import { CallRecord, PublicPlayer, PublicSeries } from '../../core/models';
import { DailyBoard, DailyService } from '../../core/daily';
import { GameOverComponent } from './game-over.component';
import { EffectsSettingsService } from '../../core/effects-settings.service';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { fakeWindow } from '../../core/testing/fake-window';

const p = (userId: string, displayName: string, linesCompleted: number, over: Partial<PublicPlayer> = {}): PublicPlayer => ({
  userId,
  displayName,
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted,
  quit: false,
  ...over,
});

const players = [p('c', 'Cara', 3), p('a', 'Ann', 5), p('b', 'Ben', 5), p('d', 'Dev', 3, { quit: true })];
const calls: CallRecord[] = Array.from({ length: 21 }, (_, i) => ({ number: i + 1, byUserId: 'a', auto: false, at: i }));

describe('GameOverComponent', () => {
  /** Bursts asked for, and how many were stopped again. */
  let bursts: { canvas: HTMLCanvasElement; size: BurstSize }[];
  let stopped: number;

  beforeEach(() => {
    bursts = [];
    stopped = 0;
    TestBed.configureTestingModule({
      imports: [GameOverComponent],
      providers: [
        provideRouter([]),
        { provide: BROWSER_WINDOW, useFactory: () => fakeWindow().win },
        {
          provide: ConfettiService,
          useValue: {
            canBurst: () => TestBed.inject(EffectsSettingsService).motion(),
            celebrate: (canvas: HTMLCanvasElement, size: BurstSize) => {
              bursts.push({ canvas, size });
              return () => stopped++;
            },
          },
        },
      ],
    });
  });

  function render(inputs: Record<string, unknown>, list = players) {
    const fixture = TestBed.createComponent(GameOverComponent);
    fixture.componentRef.setInput('players', list);
    fixture.componentRef.setInput('calls', calls);
    fixture.componentRef.setInput('adminUserId', 'c');
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, el, text };
  }

  it('confetti follows Effects: a burst on Full, still paper on Reduced, nothing on Off', () => {
    const fx = TestBed.inject(EffectsSettingsService);

    fx.setLevel('full');
    let el = render({ winnerUserIds: ['a'], meId: 'c' }).el;
    expect(el.querySelector('canvas.burst')).not.toBeNull();
    expect(el.querySelector('.over')!.classList).not.toContain('over--still');
    expect(bursts.length).toBe(1);

    fx.setLevel('reduced');
    el = render({ winnerUserIds: ['a'], meId: 'c' }).el;
    expect(el.querySelector('.over')!.classList).toContain('over--still');
    expect(el.querySelectorAll('.confetti i').length).toBeGreaterThan(0);

    fx.setLevel('off');
    el = render({ winnerUserIds: ['a'], meId: 'c' }).el;
    expect(el.querySelector('.confetti')).toBeNull();
    expect(el.querySelector('canvas.burst')).toBeNull();
    expect(bursts.length).toBe(2); // Reduced asked (the real service draws nothing); Off never asks.
  });

  it('says "So close!" with a shake to a player left on 4 lines', () => {
    const close = [p('c', 'Cara', 4), p('a', 'Ann', 5)];
    TestBed.inject(EffectsSettingsService).setLevel('full');
    const { el, text } = render({ winnerUserIds: ['a'], meId: 'c' }, close);
    expect(text('.js-so-close')).toBe('So close!');
    expect(el.querySelector('.js-so-close')!.classList).toContain('so-close--shake');
  });

  it('keeps "So close!" still under Reduced, hides it under Off, and never shows it to the winner or on 3 lines', () => {
    const close = [p('c', 'Cara', 4), p('a', 'Ann', 5), p('e', 'Eve', 3)];
    const fx = TestBed.inject(EffectsSettingsService);
    fx.setLevel('reduced');
    const still = render({ winnerUserIds: ['a'], meId: 'c' }, close).el.querySelector('.js-so-close')!;
    expect(still.classList).not.toContain('so-close--shake');
    expect(render({ winnerUserIds: ['a'], meId: 'a' }, close).el.querySelector('.js-so-close')).toBeNull();
    expect(render({ winnerUserIds: ['a'], meId: 'e' }, close).el.querySelector('.js-so-close')).toBeNull();
    fx.setLevel('off');
    expect(render({ winnerUserIds: ['a'], meId: 'c' }, close).el.querySelector('.js-so-close')).toBeNull();
  });

  it('says "You win!" with the winning call for a sole winner', () => {
    const { text } = render({ winnerUserIds: ['a'], meId: 'a' });
    expect(text('h1')).toBe('You win!');
    expect(text('.stamp')).toBe('Bingo');
    expect(text('.over__sub')).toBe('You got BINGO. Last call: 21 by you (call 21).');
  });

  it('offers "Leave room" instead of the lobby to a guest', () => {
    expect(render({ winnerUserIds: ['a'], meId: 'c' }).text('.js-lobby')).toBe('Back to lobby');
    expect(render({ winnerUserIds: ['a'], meId: 'c', guest: true }).text('.js-lobby')).toBe('Leave room');
  });

  it('names another winner and tells me my lines', () => {
    const { text } = render({ winnerUserIds: ['a'], meId: 'c' });
    expect(text('h1')).toBe('Ann wins');
    expect(text('.over__sub')).toBe('Ann got BINGO. Last call: 21 by Ann (call 21). You had 3 of 5 lines.');
  });

  it('names co-winners with "&" and stamps co-winners', () => {
    const { el, text } = render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    expect(text('h1')).toBe('Ann & Ben win');
    expect(text('.stamp')).toBe('Bingo · co-winners');
    expect(text('.over__sub')).toBe('Ann and Ben got BINGO together. Last call: 21 by Ann (call 21). You had 3 of 5 lines.');
    expect(el.querySelectorAll('.hero__duo .crown').length).toBe(2);
  });

  it('puts me first when I share the win', () => {
    const { text } = render({ winnerUserIds: ['a', 'b'], meId: 'b' });
    expect(text('h1')).toBe('You & Ann win');
    expect(text('.over__sub')).toBe('You and Ann got BINGO together. Last call: 21 by Ann (call 21).');
  });

  it('names three co-winners together', () => {
    const list = [p('a', 'Ann', 5), p('b', 'Ben', 5), p('c', 'Cara', 6), p('d', 'Dev', 2)];
    const { text } = render({ winnerUserIds: ['a', 'b', 'c'], meId: 'd' }, list);
    expect(text('h1')).toBe('Ann, Ben & Cara win');
    expect(text('.over__sub')).toBe('Ann, Ben and Cara got BINGO together. Last call: 21 by Ann (call 21). You had 2 of 5 lines.');
  });

  it('says when the last call was auto-called, and for whom', () => {
    const auto: CallRecord[] = [...calls.slice(0, 20), { number: 21, byUserId: 'c', auto: true, at: 20 }];
    expect(render({ winnerUserIds: ['a'], meId: 'a', calls: auto }).text('.over__sub')).toBe(
      'You got BINGO. Last call: 21, auto-called for Cara (call 21).',
    );
    expect(render({ winnerUserIds: ['a'], meId: 'c', calls: auto }).text('.over__sub')).toBe(
      'Ann got BINGO. Last call: 21, auto-called for you (call 21). You had 3 of 5 lines.',
    );
  });

  it('tells a player one short of BINGO which numbers would have finished it', () => {
    // 1..25 row-major with 1..20 called except 17 and 20: rows 0-2 and column 0 done (4 lines).
    const layout = Array.from({ length: 25 }, (_, i) => i + 1);
    const called = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21];
    const list = [p('a', 'Ann', 5), p('c', 'Cara', 4)];
    const { text } = render({ winnerUserIds: ['a'], meId: 'c', yourLayout: layout, calledNumbers: called }, list);
    expect(text('.over__sub')).toBe('Ann got BINGO. Last call: 21 by Ann (call 21). You had 4 of 5 lines: 17 would have made your fifth.');
  });

  it('lists every number that would have finished a board one short', () => {
    // Rows 0-3 called: any one of 21..25 finishes a column.
    const layout = Array.from({ length: 25 }, (_, i) => i + 1);
    const called = Array.from({ length: 20 }, (_, i) => i + 1);
    const list = [p('a', 'Ann', 5), p('c', 'Cara', 4)];
    const { text } = render({ winnerUserIds: ['a'], meId: 'c', yourLayout: layout, calledNumbers: called }, list);
    expect(text('.over__sub')).toContain('You had 4 of 5 lines: 21, 22, 23, 24 or 25 would have made your fifth.');
  });

  it('counts to six lines on a 6x6 board', () => {
    // 1..36 row-major with rows 0-4 called: any one of 31..36 finishes a column (or a diagonal) for the sixth line.
    const layout = Array.from({ length: 36 }, (_, i) => i + 1);
    const called = Array.from({ length: 30 }, (_, i) => i + 1);
    const list = [p('a', 'Ann', 6), p('c', 'Cara', 5)];
    TestBed.inject(EffectsSettingsService).setLevel('full');
    const { text } = render({ winnerUserIds: ['a'], meId: 'c', yourLayout: layout, calledNumbers: called, linesToWin: 6 }, list);
    expect(text('.over__sub')).toContain('You had 5 of 6 lines: 31, 32, 33, 34, 35 or 36 would have made your sixth.');
    expect(text('.js-so-close')).toBe('So close!');
    expect(render({ winnerUserIds: [], meId: 'c', linesToWin: 6 }, list).text('.over__sub')).toBe('Nobody finished six lines.');
  });

  it('explains a win by default when everyone else quit', () => {
    const list = [p('a', 'Ann', 2), p('b', 'Ben', 1, { quit: true })];
    const { text } = render({ winnerUserIds: ['a'], meId: 'b' }, list);
    expect(text('.over__sub')).toBe('Ann was the last player left.');
  });

  it('escapes names in the subline', () => {
    const list = [p('a', '<i>Ann</i>', 2), p('b', 'Ben', 1, { quit: true })];
    const { el } = render({ winnerUserIds: ['a'], meId: 'b' }, list);
    expect(el.querySelector('.over__sub i')).toBeNull();
    expect(el.querySelector('.over__sub')!.textContent).toContain('<i>Ann</i>');
  });

  it('sorts standings by winner then lines, sharing ranks on ties', () => {
    const { fixture, el } = render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    const s = fixture.componentInstance.standings();
    expect(s.map((x) => x.player.userId)).toEqual(['a', 'b', 'c', 'd']);
    expect(s.map((x) => x.rank)).toEqual([1, 1, 3, 3]);
    expect(s.map((x) => x.seat)).toEqual([1, 2, 0, 3]);
    expect(el.querySelectorAll('.stand .win').length).toBe(2);
    expect(el.querySelector('.stand li.me')!.textContent).toContain('Cara');
    expect(el.querySelectorAll('.stand li')[3].textContent).toContain('3 of 5 lines · quit');
  });

  it('says how many hints each player used, and nothing for those who used none', () => {
    const list = [p('c', 'Cara', 3, { hintsUsed: 1 }), p('a', 'Ann', 5, { hintsUsed: 3 }), p('b', 'Ben', 5), p('d', 'Dev', 3, { quit: true, hintsUsed: 2 })];
    const { el } = render({ winnerUserIds: ['a'], meId: 'c' }, list);
    const rows = Array.from(el.querySelectorAll('.stand li small')).map((s) => s.textContent!.trim());
    expect(rows).toEqual(['5 of 5 lines · used 3 hints', '5 of 5 lines', '3 of 5 lines · used 1 hint', '3 of 5 lines · quit · used 2 hints']);
  });

  it('shows Play again only to the host and emits both outputs', () => {
    const guest = render({ winnerUserIds: ['a'], meId: 'b', isHost: false });
    expect(guest.el.querySelector('.js-again')).toBeNull();
    expect(guest.text('.over__acts .notice')).toBe('Cara can start a new round.');

    const host = render({ winnerUserIds: ['a'], meId: 'c', isHost: true });
    let again = 0;
    let lobby = 0;
    host.fixture.componentInstance.playAgain.subscribe(() => again++);
    host.fixture.componentInstance.backToLobby.subscribe(() => lobby++);
    host.el.querySelector<HTMLButtonElement>('.js-again')!.click();
    host.el.querySelector<HTMLButtonElement>('.js-lobby')!.click();
    expect(again).toBe(1);
    expect(lobby).toBe(1);
  });

  it('says there is no next round once the host left', () => {
    const { el, text } = render({ winnerUserIds: ['a'], meId: 'b', isHost: false, hostLeft: true, adminUserId: '' });
    expect(el.querySelector('.js-again')).toBeNull();
    expect(text('.js-host-left')).toBe("The host left, so this room has no next round. Leave when you're done.");
  });

  it('focuses the headline and skips confetti when there is no winner', () => {
    const { el, text } = render({ winnerUserIds: [], meId: 'c' });
    expect(el.querySelector('.confetti')).toBeNull();
    expect(el.querySelector('canvas')).toBeNull();
    expect(bursts).toEqual([]);
    expect(text('h1')).toBe('Game over');
  });

  it('keeps the still paper confetti as the reduced-motion fallback', () => {
    const { el } = render({ winnerUserIds: ['a'], meId: 'c' });
    expect(el.querySelectorAll('.confetti i').length).toBe(8);
  });

  it('fires a big burst on its own canvas for the winner', () => {
    const { el } = render({ winnerUserIds: ['a'], meId: 'a' });
    expect(bursts.length).toBe(1);
    expect(bursts[0].size).toBe('big');
    expect(bursts[0].canvas).toBe(el.querySelector<HTMLCanvasElement>('canvas.burst')!);
    expect(bursts[0].canvas.getAttribute('aria-hidden')).toBe('true');
  });

  it('fires a big burst for each co-winner', () => {
    render({ winnerUserIds: ['a', 'b'], meId: 'b' });
    expect(bursts.map((b) => b.size)).toEqual(['big']);
  });

  it('only a small one for everyone else, quitters included', () => {
    render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    render({ winnerUserIds: ['a'], meId: 'd' });
    expect(bursts.map((b) => b.size)).toEqual(['light', 'light']);
  });

  it('stops the burst when the screen goes away (new round, leaving the room)', () => {
    const { fixture } = render({ winnerUserIds: ['a'], meId: 'a' });
    expect(stopped).toBe(0);
    fixture.destroy();
    expect(stopped).toBe(1);
  });

  it('tags guests and bots in the standings and says a practice game was not saved', () => {
    const list = [p('me', 'Maya', 5), p('guest-1', 'Visitor', 2, { guest: true }), p('bot-1', 'Bot 1', 4, { bot: { level: 'normal' } })];
    const { el, text } = render({ winnerUserIds: ['me'], meId: 'me', practice: true }, list);
    const rows = el.querySelectorAll('.stand li');
    expect(rows[1].querySelector('.chip--bot')?.textContent?.trim()).toBe('Normal bot');
    expect(rows[2].querySelector('.chip--guest')?.textContent?.trim()).toBe('Guest');
    expect(text('.js-practice')).toBe("Practice game with a bot: not saved to anyone's history or stats.");
    expect(render({ winnerUserIds: ['a'], meId: 'c' }).el.querySelector('.js-practice')).toBeNull();
  });

  it('names a winning bot', () => {
    const list = [p('me', 'Maya', 3), p('bot-1', 'Bot 1', 5, { bot: { level: 'hard' } })];
    expect(render({ winnerUserIds: ['bot-1'], meId: 'me', practice: true }, list).text('h1')).toBe('Bot 1 wins');
  });

  describe('series', () => {
    const row = (userId: string, displayName: string, points: number, left = false) => ({ userId, displayName, points, left, guest: false, bot: false });
    const running: PublicSeries = { bestOf: 5, target: 3, games: 2, scores: [row('a', 'Ann', 2), row('b', 'Ben', 0), row('c', 'Cara', 0), row('d', 'Dev', 0, true)], championUserIds: [] };
    const won: PublicSeries = { bestOf: 5, target: 3, games: 4, scores: [row('c', 'Cara', 0), row('a', 'Ann', 3), row('d', 'Dev', 1, true), row('b', 'Ben', 1)], championUserIds: ['a'] };

    it('shows nothing about a series when it is off', () => {
      const { el, text } = render({ winnerUserIds: ['a'], meId: 'b', isHost: true });
      expect(el.querySelector('.js-series-over')).toBeNull();
      expect(el.querySelector('.js-series-next')).toBeNull();
      expect(text('.js-again')).toBe('Play again');
    });

    it('between games: the game result and one line saying which game this was, no running score', () => {
      const { el, text } = render({ winnerUserIds: ['a'], meId: 'b', isHost: true, series: running });
      expect(text('h1')).toBe('Ann wins');
      expect(text('.js-series-next')).toBe('Game 2 of 5 · next game starts soon');
      expect(el.querySelector('.js-series-over')).toBeNull();
      expect(el.querySelector('.js-series-row')).toBeNull();
      expect(el.querySelector('.js-champ')).toBeNull();
      expect(el.textContent).not.toContain('Ann 2');
      expect(text('.js-again')).toBe('Play again');
    });

    it('counts past the series length when more players keep it going', () => {
      const long: PublicSeries = { ...running, bestOf: 3, target: 2, games: 4 };
      expect(render({ winnerUserIds: ['a'], meId: 'b', series: long }).text('.js-series-next')).toBe('Game 4 · best of 3 · next game starts soon');
    });

    it('promises no next game once the host has left', () => {
      expect(render({ winnerUserIds: ['a'], meId: 'b', series: running, hostLeft: true }).text('.js-series-next')).toBe('Game 2 of 5');
    });

    it('when the series ends: the champion and every player with the games they won, most first', () => {
      const { el, text } = render({ winnerUserIds: ['a'], meId: 'b', isHost: true, series: won });
      expect(el.querySelector('.js-series-next')).toBeNull();
      expect(text('.js-series-win')).toBe('Ann wins the series 3–1');
      expect(el.querySelector('.series-over__crown svg')).not.toBeNull();
      const rows = Array.from(el.querySelectorAll('.js-series-row'));
      const cells = (r: Element) => Array.from(r.children).map((c) => c.textContent!.replace(/\s+/g, ' ').trim()).join(' | ');
      expect(rows.map(cells)).toEqual(['Ann Champion | 3 wins', 'Ben You | 1 win', 'Dev left | 1 win', 'Cara | 0 wins']);
      expect(rows[2].classList).toContain('is-left');
      expect(text('.js-champ')).toBe('Champion');
      expect(text('.js-again')).toBe('New series');
      expect(text('[role="status"].vh')).toContain('Ann wins the series 3 to 1.');
    });

    it('crowns co-champions together', () => {
      const shared: PublicSeries = { bestOf: 3, target: 2, games: 3, scores: [row('a', 'Ann', 2), row('b', 'Ben', 2), row('c', 'Cara', 1)], championUserIds: ['a', 'b'] };
      const { el, text } = render({ winnerUserIds: ['a', 'b'], meId: 'c', series: shared });
      expect(text('.js-series-win')).toBe('Ann and Ben share the series 2–1');
      expect(el.querySelectorAll('.js-series-over .js-champ').length).toBe(2);
    });

    it('tells everyone else the host can start a new series', () => {
      const { el } = render({ winnerUserIds: ['a'], meId: 'b', isHost: false, series: won });
      expect(el.textContent).toContain('Cara can start a new series.');
    });

    it('speaks to the champion', () => {
      const { text } = render({ winnerUserIds: ['a'], meId: 'a', series: won });
      expect(text('.js-series-win')).toBe('You win the series 3–1');
    });
  });

  describe('teams', () => {
    // Red: Ann (finished), Cara. Blue: Ben, Dev.
    const teamed = [
      p('a', 'Ann', 5, { team: 'red' }),
      p('b', 'Ben', 3, { team: 'blue' }),
      p('c', 'Cara', 2, { team: 'red' }),
      p('d', 'Dev', 4, { team: 'blue' }),
    ];

    it('names the winning team and the teammate who got BINGO', () => {
      const { el, text } = render({ winnerUserIds: ['a', 'c'], finisherUserIds: ['a'], teams: true, meId: 'c' }, teamed);
      expect(text('#over-heading')).toBe('Red team wins!');
      expect(text('.js-stamp')).toBe('Bingo · Red team');
      expect(el.querySelector<HTMLElement>('.js-stamp')!.dataset['team']).toBe('red');
      expect(text('.over__sub')).toBe('Ann got BINGO for the Red team. Last call: 21 by Ann (call 21).');
      // Everyone on the team is a winner; each name wears its team.
      expect(Array.from(el.querySelectorAll('.stand li')).filter((li) => li.querySelector('.win')).length).toBe(2);
      expect(Array.from(el.querySelectorAll('.js-team-chip')).map((c) => c.textContent)).toEqual(['Red', 'Red', 'Blue', 'Blue']);
    });

    it('tells the losing team their own lines', () => {
      const { text } = render({ winnerUserIds: ['a', 'c'], finisherUserIds: ['a'], teams: true, meId: 'b' }, teamed);
      expect(text('#over-heading')).toBe('Red team wins!');
      expect(text('.over__sub')).toBe('Ann got BINGO for the Red team. Last call: 21 by Ann (call 21). You had 3 of 5 lines.');
    });

    it('says "You" when I finished for my team', () => {
      const { text } = render({ winnerUserIds: ['a', 'c'], finisherUserIds: ['a'], teams: true, meId: 'a' }, teamed);
      expect(text('.over__sub')).toBe('You got BINGO for the Red team. Last call: 21 by you (call 21).');
    });

    it('calls both teams finishing on one call a draw', () => {
      const list = teamed.map((x) => (x.userId === 'b' ? { ...x, linesCompleted: 5 } : x));
      const { el, text } = render({ winnerUserIds: ['a', 'b', 'c', 'd'], finisherUserIds: ['a', 'b'], teams: true, meId: 'b' }, list);
      expect(text('#over-heading')).toBe("It's a draw!");
      expect(text('.js-stamp')).toBe('Bingo · draw');
      expect(el.querySelector<HTMLElement>('.js-stamp')!.dataset['team']).toBeUndefined();
      expect(text('.over__sub')).toBe('You (Blue) and Ann (Red) got BINGO on the same call. Last call: 21 by Ann (call 21).');
    });

    it('gives the game to the team still playing when the other left', () => {
      const { text } = render({ winnerUserIds: ['a', 'c'], finisherUserIds: [], teams: true, meId: 'a' }, teamed);
      expect(text('#over-heading')).toBe('Red team wins!');
      expect(text('.over__sub')).toBe('The Blue team left, so the game goes to Red.');
    });
  });

  describe('in a daily challenge room', () => {
    const board: DailyBoard = {
      day: '2026-12-13', number: 1, scope: 'all', players: 1, winners: 1,
      rows: [{ rank: 1, displayName: 'Ann', outcome: 'won', calls: 21, finishedAt: 1, you: true }],
      me: { rank: 1, displayName: 'Ann', outcome: 'won', calls: 21, finishedAt: 1, you: true },
    };

    beforeEach(() => {
      TestBed.overrideProvider(DailyService, {
        useValue: { board: () => Promise.resolve(board), status: () => Promise.reject(new Error('offline')) },
      });
    });

    it('shows the daily result instead of next-round controls', async () => {
      const list = [p('a', 'Ann', 5), p('bot-1', 'Bot 1', 3, { bot: { level: 'hard' } })];
      const { fixture, el, text } = render(
        { winnerUserIds: ['a'], meId: 'a', isHost: true, practice: true, calledNumbers: calls.map((c) => c.number), daily: { day: '2026-12-13', number: 1, ranked: true } },
        list
      );
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('.js-daily-results')).not.toBeNull();
      expect(el.querySelector('.js-again')).toBeNull();
      expect(el.querySelector('.js-practice')).toBeNull();
      expect(text('.js-daily-you')).toBe('You won in 21 calls');
      expect(text('.js-daily-rank')).toBe('#1 of 1 winner today');
    });
  });
});
