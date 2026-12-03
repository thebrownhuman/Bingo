import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PublicPlayer } from '../../core/models';
import { PlayerListComponent } from './player-list.component';

const p = (over: Partial<PublicPlayer>): PublicPlayer => ({
  userId: 'x',
  displayName: 'X',
  role: 'player',
  ready: false,
  connected: true,
  linesCompleted: 0,
  quit: false,
  ...over,
});

describe('PlayerListComponent', () => {
  let fixture: ComponentFixture<PlayerListComponent>;
  let el: HTMLElement;

  const players = [
    p({ userId: 'host', displayName: 'Alex Rivera', role: 'admin', ready: true, linesCompleted: 2 }),
    p({ userId: 'me', displayName: 'Maya', ready: false, linesCompleted: 1 }),
    p({ userId: 'away', displayName: 'Sam', connected: false }),
    p({ userId: 'gone', displayName: 'Tom', quit: true, connected: false }),
  ];

  function setup(inputs: Record<string, unknown>): void {
    fixture = TestBed.createComponent(PlayerListComponent);
    fixture.componentRef.setInput('players', players);
    fixture.componentRef.setInput('adminUserId', 'host');
    fixture.componentRef.setInput('meId', 'me');
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const rows = () => Array.from(el.querySelectorAll<HTMLElement>('li.player'));

  beforeEach(() => TestBed.configureTestingModule({ imports: [PlayerListComponent] }));

  it('renders initials, You tag and host crown', () => {
    setup({ status: 'setup' });
    expect(rows().length).toBe(4);
    expect(rows()[0].querySelector('.avatar')?.textContent?.trim()).toBe('AR');
    expect(rows()[0].querySelector('.crown')).toBeTruthy();
    expect(rows()[1].querySelector('.tag-you')).toBeTruthy();
  });

  it('shows ready state in setup and hides lines', () => {
    setup({ status: 'setup' });
    expect(rows()[0].querySelector('.ready')).toBeTruthy();
    expect(rows()[1].querySelector('.not-ready')).toBeTruthy();
    expect(el.querySelector('.lines')).toBeNull();
  });

  it('shows lines progress and current turn in game', () => {
    setup({ status: 'in_progress', currentTurnUserId: 'me' });
    expect(rows()[0].querySelectorAll('.pip.on').length).toBe(2);
    expect(rows()[1].classList).toContain('is-turn');
    expect(rows()[1].getAttribute('aria-current')).toBe('true');
    expect(el.querySelector('.ready')).toBeNull();
  });

  it('marks away and left players', () => {
    setup({ status: 'in_progress' });
    expect(rows()[2].classList).toContain('is-away');
    expect(rows()[2].textContent).toContain('away');
    expect(rows()[3].classList).toContain('is-left');
    expect(rows()[3].classList).not.toContain('is-away');
  });

  it('only shows kick when showKick, never for host/me/left, and emits userId', () => {
    setup({ status: 'setup' });
    expect(el.querySelector('.kick')).toBeNull();

    setup({ status: 'setup', showKick: true });
    const kicks = el.querySelectorAll<HTMLButtonElement>('.kick');
    expect(kicks.length).toBe(1);
    let emitted: string | undefined;
    fixture.componentInstance.kick.subscribe((id) => (emitted = id));
    kicks[0].click();
    expect(emitted).toBe('away');
  });
});
