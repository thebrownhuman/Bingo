import { TestBed } from '@angular/core/testing';
import { CallRecord, PublicPlayer } from '../../core/models';
import { GameOverComponent } from './game-over.component';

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
  beforeEach(() => TestBed.configureTestingModule({ imports: [GameOverComponent] }));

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

  it('says "You win!" with the winning call for a sole winner', () => {
    const { text } = render({ winnerUserIds: ['a'], meId: 'a' });
    expect(text('h1')).toBe('You win!');
    expect(text('.stamp')).toBe('Bingo');
    expect(text('.over__sub')).toBe('You finished line five on call 21.');
  });

  it('names another winner and tells me my lines', () => {
    const { text } = render({ winnerUserIds: ['a'], meId: 'c' });
    expect(text('h1')).toBe('Ann wins');
    expect(text('.over__sub')).toBe('Line five on call 21. You had 3 of 5.');
  });

  it('names co-winners with "&" and stamps co-winners', () => {
    const { el, text } = render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    expect(text('h1')).toBe('Ann & Ben win');
    expect(text('.stamp')).toBe('Bingo · co-winners');
    expect(text('.over__sub')).toBe('Both finished line five on the same call: 21.');
    expect(el.querySelectorAll('.hero__duo .crown').length).toBe(2);
  });

  it('puts me first when I share the win', () => {
    const { text } = render({ winnerUserIds: ['a', 'b'], meId: 'b' });
    expect(text('h1')).toBe('You & Ann win');
    expect(text('.over__sub')).toBe('You and Ann finished line five on the same call: 21.');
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

  it('focuses the headline and skips confetti when there is no winner', () => {
    const { el, text } = render({ winnerUserIds: [], meId: 'c' });
    expect(el.querySelector('.confetti')).toBeNull();
    expect(text('h1')).toBe('Game over');
  });

  it('shows confetti for a winner', () => {
    const { el } = render({ winnerUserIds: ['a'], meId: 'c' });
    expect(el.querySelectorAll('.confetti i').length).toBe(8);
  });
});
