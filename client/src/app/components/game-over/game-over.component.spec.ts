import { TestBed } from '@angular/core/testing';
import { PublicPlayer } from '../../core/models';
import { GameOverComponent } from './game-over.component';

const p = (userId: string, displayName: string, linesCompleted: number, quit = false): PublicPlayer => ({
  userId,
  displayName,
  role: 'player',
  ready: true,
  connected: true,
  linesCompleted,
  quit,
});

const players = [p('c', 'Cara', 3), p('a', 'Ann', 5), p('b', 'Ben', 5), p('d', 'Dev', 3, true)];

describe('GameOverComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [GameOverComponent] }));

  function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(GameOverComponent);
    fixture.componentRef.setInput('players', players);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('says "You won!" for a sole winner', () => {
    const { el } = render({ winnerUserIds: ['a'], meId: 'a' });
    expect(el.querySelector('.headline')?.textContent).toContain('You won!');
  });

  it('names co-winners with "&"', () => {
    const { el } = render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    expect(el.querySelector('.headline')?.textContent).toContain('Ann & Ben won');
  });

  it('tells a co-winner who they shared with', () => {
    const { el } = render({ winnerUserIds: ['a', 'b'], meId: 'b' });
    expect(el.querySelector('.headline')?.textContent).toContain('You tied for the win!');
    expect(el.querySelector('.subline')?.textContent).toContain('Shared with Ann');
  });

  it('sorts standings by winner then lines, sharing ranks on ties', () => {
    const { fixture, el } = render({ winnerUserIds: ['a', 'b'], meId: 'c' });
    const s = fixture.componentInstance.standings();
    expect(s.map((x) => x.player.userId)).toEqual(['a', 'b', 'c', 'd']);
    expect(s.map((x) => x.rank)).toEqual([1, 1, 3, 3]);
    expect(el.querySelectorAll('.badge').length).toBe(2);
  });

  it('shows Play again only to the host and emits both outputs', () => {
    const guest = render({ winnerUserIds: ['a'], meId: 'c', isHost: false });
    expect(guest.el.querySelector('.btn-primary')).toBeNull();

    const host = render({ winnerUserIds: ['a'], meId: 'c', isHost: true });
    let again = 0;
    let lobby = 0;
    host.fixture.componentInstance.playAgain.subscribe(() => again++);
    host.fixture.componentInstance.backToLobby.subscribe(() => lobby++);
    host.el.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    host.el.querySelector<HTMLButtonElement>('.btn-secondary')!.click();
    expect(again).toBe(1);
    expect(lobby).toBe(1);
  });

  it('skips confetti when there is no winner', () => {
    const { el } = render({ winnerUserIds: [], meId: 'c' });
    expect(el.querySelector('app-confetti')).toBeNull();
    expect(el.querySelector('.headline')?.textContent).toContain('Game over');
  });
});
