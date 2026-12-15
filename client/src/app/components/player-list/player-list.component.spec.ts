import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PartyStatus, PublicPartyState, PublicPlayer } from '../../core/models';
import {
  PlayerListComponent,
  PlayersDialogComponent,
  PlayersDialogData,
  PlayersStripComponent,
  HostPickerDialogComponent,
  HostPickerData,
  hostBlock,
  gameStatus,
  pipsFor,
  playerRows,
  stripLabel,
  linesLabel,
} from './player-list.component';

const p = (over: Partial<PublicPlayer>): PublicPlayer => ({
  userId: 'x',
  displayName: 'X',
  role: 'player',
  ready: false,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
  ...over,
});

const players = [
  p({ userId: 'host', displayName: 'Alex Rivera', role: 'admin', ready: true, linesCompleted: 2 }),
  p({ userId: 'me', displayName: 'Maya', ready: false, linesCompleted: 1 }),
  p({ userId: 'drop', displayName: 'Sam', connected: false }),
  p({ userId: 'away', displayName: 'Theo', connected: false, away: true, linesCompleted: 7 }),
  p({ userId: 'gone', displayName: 'Tom', quit: true, connected: false }),
];

describe('playerRows / gameStatus / stripLabel', () => {
  const rows = playerRows(players, { meId: 'me', adminUserId: 'host', currentTurnUserId: 'host', status: 'in_progress' });

  it('flags me, host, turn and presence, and caps lines at five', () => {
    expect(rows.map((r) => r.presence)).toEqual(['connected', 'connected', 'dropped', 'away', 'dropped']);
    expect(rows[0].isHost && rows[0].isTurn).toBeTrue();
    expect(rows[1].isMe).toBeTrue();
    expect(rows[3].lines).toBe(5);
    expect(rows.map((r) => r.seat)).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives each presence its in-game status words', () => {
    expect(rows.map((r) => gameStatus(r))).toEqual(['Calling now', 'Online', 'Reconnecting', 'Away · auto-calling', 'Quit · watching']);
  });

  it('counts lines against six on a 6x6 board, with a pip for each', () => {
    const six = playerRows(players, { meId: 'me', adminUserId: 'host', currentTurnUserId: 'host', status: 'in_progress', linesToWin: 6 });
    expect(six[0].toWin).toBe(6);
    expect(stripLabel(six[0])).toBe('Alex Rivera, host. Calling now. 2 of 6 lines.');
    expect(pipsFor(6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(pipsFor(5)).toEqual([0, 1, 2, 3, 4]);
  });

  it('builds the strip button label', () => {
    expect(stripLabel(rows[0])).toBe('Alex Rivera, host. Calling now. 2 of 5 lines.');
    expect(stripLabel(rows[1])).toBe('Maya (you). Online. 1 of 5 lines.');
  });

  it('says "guest" in the strip label of a guest seat', () => {
    const [guestRow] = playerRows([p({ userId: 'guest-1', displayName: 'Visitor', guest: true })], {
      meId: 'me',
      adminUserId: 'host',
      currentTurnUserId: null,
      status: 'in_progress',
    });
    expect(guestRow.isGuest).toBeTrue();
    expect(stripLabel(guestRow)).toBe('Visitor, guest. Online. 0 of 5 lines.');
  });

  it('says the bot level in the strip label of a bot seat', () => {
    const [botRow] = playerRows([p({ userId: 'bot-1', displayName: 'Bot 1', bot: { level: 'hard' } })], {
      meId: 'me',
      adminUserId: 'host',
      currentTurnUserId: null,
      status: 'in_progress',
    });
    expect(botRow.bot).toBe('Hard bot');
    expect(stripLabel(botRow)).toBe('Bot 1, hard bot. Online. 0 of 5 lines.');
  });

  it('keeps a hidden count (Blind mode) as null and says so instead of a number', () => {
    const blind = playerRows([p({ userId: 'me', displayName: 'Maya', linesCompleted: 2 }), p({ userId: 'rival', displayName: 'Rin', linesCompleted: null })], {
      meId: 'me',
      adminUserId: 'host',
      currentTurnUserId: null,
      status: 'in_progress',
    });
    expect(blind.map((r) => r.lines)).toEqual([2, null]);
    expect(linesLabel(blind[1])).toBe('Lines hidden until the end');
    expect(stripLabel(blind[1])).toBe('Rin. Online. Lines hidden until the end.');
    expect(stripLabel(blind[0])).toBe('Maya (you). Online. 2 of 5 lines.');
  });

  it('marks nobody as on turn outside a game', () => {
    const setup = playerRows(players, { meId: 'me', adminUserId: 'host', currentTurnUserId: 'host', status: 'setup' });
    expect(setup.some((r) => r.isTurn)).toBeFalse();
  });
});

describe('PlayerListComponent', () => {
  let fixture: ComponentFixture<PlayerListComponent>;
  let el: HTMLElement;

  beforeEach(() => TestBed.configureTestingModule({ imports: [PlayerListComponent] }));

  function setup(inputs: Record<string, unknown>, list = players): void {
    fixture = TestBed.createComponent(PlayerListComponent);
    fixture.componentRef.setInput('players', list);
    fixture.componentRef.setInput('adminUserId', 'host');
    fixture.componentRef.setInput('meId', 'me');
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const rowText = (i: number) => el.querySelectorAll('.prow')[i].textContent!.replace(/\s+/g, ' ').trim();

  it('shows ready state, You and Host chips in room setup', () => {
    setup({ status: 'setup' });
    expect(rowText(0)).toContain('Host');
    expect(rowText(0)).toContain('Board set');
    expect(el.querySelectorAll('.prow')[0].querySelector('.chip--ready')).not.toBeNull();
    expect(rowText(1)).toContain('You');
    expect(rowText(1)).toContain('Arranging their board…');
    expect(rowText(2)).toContain('Reconnecting…');
  });

  it('crowns the series champions until a new series starts', () => {
    setup({ status: 'setup', championIds: ['me'] });
    const champs = el.querySelectorAll('.js-champ');
    expect(champs.length).toBe(1);
    expect(rowText(1)).toContain('Champion');
    expect(champs[0].querySelector('svg')).not.toBeNull();
    setup({ status: 'setup' });
    expect(el.querySelector('.js-champ')).toBeNull();
  });

  it('tags guest seats in the list, in setup and in game', () => {
    const withGuest = [...players.slice(0, 2), p({ userId: 'guest-1', displayName: 'Visitor', guest: true })];
    setup({ status: 'setup' }, withGuest);
    expect(el.querySelectorAll('.prow')[2].querySelector('.chip--guest')?.textContent?.trim()).toBe('Guest');
    expect(el.querySelectorAll('.chip--guest').length).toBe(1);
    setup({ status: 'in_progress' }, withGuest);
    expect(el.querySelectorAll('.prow')[2].querySelector('.chip--guest')).not.toBeNull();
  });

  it('tags bot seats with their level and lets the host remove them', () => {
    const withBot = [...players.slice(0, 2), p({ userId: 'bot-1', displayName: 'Bot 1', ready: true, bot: { level: 'easy' } })];
    setup({ status: 'setup', showKick: true }, withBot);
    const row = el.querySelectorAll('.prow')[2];
    expect(row.querySelector('.chip--bot')?.textContent?.trim()).toBe('Easy bot');
    expect(row.querySelector('.chip--guest')).toBeNull();
    let kicked = '';
    fixture.componentInstance.kick.subscribe((id: string) => (kicked = id));
    row.querySelector<HTMLButtonElement>('[aria-label="Remove Bot 1 from the party"]')!.click();
    expect(kicked).toBe('bot-1');
  });

  it('shows open seats with Invite and emits invite', () => {
    setup({ status: 'setup', maxPlayers: 8 });
    const open = el.querySelector('.prow--open')!;
    expect(open.textContent).toContain('3 open seats');
    let invited = 0;
    fixture.componentInstance.invite.subscribe(() => invited++);
    open.querySelector('button')!.click();
    expect(invited).toBe(1);
  });

  it('hides the open-seats row when the room is full or in a game', () => {
    setup({ status: 'setup', maxPlayers: 5 });
    expect(el.querySelector('.prow--open')).toBeNull();
    setup({ status: 'in_progress', maxPlayers: 8 });
    expect(el.querySelector('.prow--open')).toBeNull();
  });

  it('shows presence and lines in a game', () => {
    setup({ status: 'in_progress', currentTurnUserId: 'host' });
    expect(rowText(0)).toContain('Online · calling now');
    expect(rowText(3)).toContain('Away');
    expect(rowText(3)).toContain('turns auto-called');
    expect(rowText(4)).toContain('Quit · watching');
    expect(el.querySelectorAll('.prow')[0].querySelector('[aria-label="2 of 5 lines"]')).not.toBeNull();
  });

  it('shows "?" with dimmed pips for a count Blind mode hides, and the real pips for mine', () => {
    setup({ status: 'in_progress', currentTurnUserId: 'host' }, [
      p({ userId: 'host', displayName: 'Alex', role: 'admin', linesCompleted: null }),
      p({ userId: 'me', displayName: 'Maya', linesCompleted: 3 }),
    ]);
    const [rival, mine] = Array.from(el.querySelectorAll<HTMLElement>('.prow'));
    expect(rival.querySelector('.js-lines-hidden')!.getAttribute('aria-label')).toBe('Lines hidden until the end');
    expect(rival.querySelector('.pips__q')!.textContent).toBe('?');
    expect(rival.querySelector('.pips--hidden')).not.toBeNull();
    expect(rival.querySelectorAll('.pips i.on').length).toBe(0);
    expect(mine.querySelector('.js-lines-hidden, .pips__q, .pips--hidden')).toBeNull();
    expect(mine.querySelector('[aria-label="3 of 5 lines"]')).not.toBeNull();
    expect(mine.querySelectorAll('.pips i.on').length).toBe(3);
  });

  it('offers kick only when allowed, never on me or a quit player', () => {
    setup({ status: 'in_progress' });
    expect(el.querySelectorAll('.icon-btn--danger').length).toBe(0);

    setup({ status: 'in_progress', showKick: true });
    const labels = [...el.querySelectorAll('.icon-btn--danger')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Remove Alex Rivera from this game', 'Remove Sam from this game', 'Remove Theo from this game']);

    let kicked = '';
    fixture.componentInstance.kick.subscribe((id) => (kicked = id));
    el.querySelectorAll<HTMLButtonElement>('.icon-btn--danger')[2].click();
    expect(kicked).toBe('away');
  });

  it('uses party wording for kick in room setup', () => {
    setup({ status: 'setup', showKick: true });
    expect(el.querySelector('.icon-btn--danger')!.getAttribute('aria-label')).toBe('Remove Alex Rivera from the party');
  });

  it('shows at most one avatar badge', () => {
    setup({ status: 'in_progress' });
    for (const a of el.querySelectorAll('app-avatar')) {
      expect(a.querySelectorAll('.avatar__b').length).toBeLessThanOrEqual(1);
    }
  });

  describe('teams', () => {
    const teamed = [
      p({ userId: 'host', displayName: 'Alex', ready: true, team: 'red' }),
      p({ userId: 'me', displayName: 'Maya', team: 'blue' }),
      p({ userId: 'cat', displayName: 'Cat', team: 'red' }),
    ];
    const heads = () => Array.from(el.querySelectorAll('.js-team-head')).map((h) => h.textContent!.replace(/\s+/g, ' ').trim());
    const names = () => Array.from(el.querySelectorAll('.prow__n')).map((n) => n.firstChild!.textContent!.trim());

    it('lists Red then Blue under headings, each name with its team chip', () => {
      setup({ status: 'setup' }, teamed);
      expect(heads()).toEqual(['Red team · 2', 'Blue team · 1']);
      expect(names()).toEqual(['Alex', 'Cat', 'Maya']);
      expect(Array.from(el.querySelectorAll('.js-team-chip')).map((c) => c.textContent)).toEqual(['Red', 'Red', 'Blue']);
      // Avatars keep their join-order colour.
      expect(el.querySelector('.js-team-move')).toBeNull();
    });

    it('says when a team has nobody on it', () => {
      setup({ status: 'setup', showTeamMove: true }, teamed.map((x) => ({ ...x, team: 'red' as const })));
      expect(heads()).toEqual(['Red team · 3', 'Blue team · 0']);
      expect(el.querySelector('.js-team-empty')!.textContent).toContain('Nobody on this team yet. Move someone here to start.');
    });

    it('lets the host move anyone to the other team in setup', () => {
      setup({ status: 'setup', showTeamMove: true }, teamed);
      const moves = Array.from(el.querySelectorAll<HTMLButtonElement>('.js-team-move'));
      expect(moves.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Move Alex to the Blue team',
        'Move Cat to the Blue team',
        'Move Maya to the Red team',
      ]);
      expect(moves[2].textContent!.trim()).toBe('Red');
      let moved: unknown = null;
      fixture.componentInstance.moveTeam.subscribe((m) => (moved = m));
      moves[1].click();
      expect(moved).toEqual({ userId: 'cat', team: 'blue' });
    });

    it('offers no team moves once the game is on', () => {
      setup({ status: 'in_progress', showTeamMove: true }, teamed);
      expect(el.querySelector('.js-team-move')).toBeNull();
      expect(heads().length).toBe(2);
    });

    it('has no headings outside teams', () => {
      setup({ status: 'setup' });
      expect(heads()).toEqual([]);
      expect(el.querySelector('.js-team-chip')).toBeNull();
    });
  });
});

describe('PlayersStripComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [PlayersStripComponent] }));

  it('labels each player and emits open on tap', () => {
    const fixture = TestBed.createComponent(PlayersStripComponent);
    fixture.componentRef.setInput('players', players);
    fixture.componentRef.setInput('adminUserId', 'host');
    fixture.componentRef.setInput('meId', 'me');
    fixture.componentRef.setInput('currentTurnUserId', 'me');
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.querySelector('.players__title')!.textContent).toContain('Players · 5');
    const buttons = el.querySelectorAll<HTMLButtonElement>('button.pl');
    expect(buttons.length).toBe(5);
    expect(buttons[1].classList).toContain('is-turn');
    expect(buttons[1].querySelector('.pl__n')!.textContent).toBe('You');
    expect(buttons[3].getAttribute('aria-label')).toBe('Theo. Away · auto-calling. 5 of 5 lines.');
    expect(buttons[4].querySelector('.chip')!.textContent).toBe('Quit');

    let opened = 0;
    fixture.componentInstance.open.subscribe(() => opened++);
    buttons[0].click();
    expect(opened).toBe(1);
  });

  it('shows "? of 5" in the strip for a hidden count', () => {
    const fixture = TestBed.createComponent(PlayersStripComponent);
    fixture.componentRef.setInput('players', [p({ userId: 'me', displayName: 'Maya', linesCompleted: 1 }), p({ userId: 'rival', displayName: 'Rin', linesCompleted: null })]);
    fixture.componentRef.setInput('meId', 'me');
    fixture.detectChanges();
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button.pl');
    expect(buttons[1].querySelector('.pl__s')!.textContent).toContain('? of 5');
    expect(buttons[1].querySelector('.pl__s')!.classList).toContain('js-lines-hidden');
    expect(buttons[1].getAttribute('aria-label')).toBe('Rin. Online. Lines hidden until the end.');
    expect(buttons[0].querySelector('.pl__s')!.textContent).toContain('1 of 5');
    expect(buttons[0].querySelector('.js-lines-hidden')).toBeNull();
  });

  it('marks the rows of rivals one line from winning', () => {
    const fixture = TestBed.createComponent(PlayersStripComponent);
    fixture.componentRef.setInput('players', players);
    fixture.componentRef.setInput('hot', [players[2].userId]);
    fixture.detectChanges();
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button.pl');
    expect(Array.from(buttons).map((b) => b.classList.contains('is-hot'))).toEqual([false, false, true, false, false]);
    expect(buttons[2].dataset['hot']).toBe('true');
  });

  it('shows each team and a Team button that opens the teammates boards', () => {
    const fixture = TestBed.createComponent(PlayersStripComponent);
    const teamed = [p({ userId: 'a', displayName: 'Ann', team: 'red' }), p({ userId: 'b', displayName: 'Bob', team: 'blue' })];
    fixture.componentRef.setInput('players', teamed);
    fixture.componentRef.setInput('meId', 'a');
    fixture.componentRef.setInput('teamBoards', 1);
    fixture.componentRef.setInput('myTeam', 'red');
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const team = el.querySelector<HTMLButtonElement>('.js-team-boards')!;
    expect(team.getAttribute('aria-label')).toBe("See your Red team's board");
    expect(team.dataset['team']).toBe('red');
    let opened = 0;
    fixture.componentInstance.openTeam.subscribe(() => opened++);
    team.click();
    expect(opened).toBe(1);
    const players = el.querySelectorAll<HTMLButtonElement>('button.pl:not(.js-team-boards)');
    expect(players[1].getAttribute('aria-label')).toBe('Bob, Blue team. Online. 0 of 5 lines.');
    expect(Array.from(el.querySelectorAll<HTMLElement>('.pl__dot')).map((d) => d.dataset['team'])).toEqual(['red', 'blue']);
  });

  it('has no Team button without teammates boards', () => {
    const fixture = TestBed.createComponent(PlayersStripComponent);
    fixture.componentRef.setInput('players', players);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.js-team-boards')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('.pl__dot')).toBeNull();
  });
});

describe('PlayersDialogComponent', () => {
  const party = (status: PartyStatus): PublicPartyState => ({
    roomCode: 'ABCD',
    adminUserId: 'host',
    status,
    maxPlayers: 6,
    players: players.slice(0, 3),
    currentTurnUserId: null,
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    yourLayout: [],
  });

  function open(status: PartyStatus, meId: string): { el: HTMLElement; kicked: string[] } {
    const kicked: string[] = [];
    const data: PlayersDialogData = {
      state: signal(party(status)),
      meId,
      isHost: signal(meId === 'host'),
      kick: (userId) => kicked.push(userId),
      makeHost: (userId) => kicked.push(`host:${userId}`),
    };
    TestBed.configureTestingModule({
      imports: [PlayersDialogComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { config: {}, close: () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(PlayersDialogComponent);
    fixture.detectChanges();
    return { el: fixture.nativeElement, kicked };
  }

  const removeLabels = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.icon-btn--danger')).map((b) => b.getAttribute('aria-label'));

  it('lets the host remove other players during setup, never themselves', () => {
    const { el, kicked } = open('setup', 'host');
    expect(removeLabels(el)).toEqual(['Remove Maya from the party', 'Remove Sam from the party']);
    el.querySelector<HTMLButtonElement>('.icon-btn--danger')!.click();
    expect(kicked).toEqual(['me']);
  });

  it('lets the host remove other players during a game', () => {
    expect(removeLabels(open('in_progress', 'host').el)).toEqual(['Remove Maya from this game', 'Remove Sam from this game']);
  });

  it('lets the host make a player who is here the host, in any phase', () => {
    const makeHostLabels = (el: HTMLElement) => Array.from(el.querySelectorAll('.js-make-host')).map((b) => b.getAttribute('aria-label'));
    const { el, kicked } = open('setup', 'host');
    // Sam is reconnecting, so only Maya can take over.
    expect(makeHostLabels(el)).toEqual(['Make Maya the host']);
    el.querySelector<HTMLButtonElement>('.js-make-host')!.click();
    expect(kicked).toEqual(['host:me']);
    TestBed.resetTestingModule();
    expect(makeHostLabels(open('finished', 'host').el)).toEqual(['Make Maya the host']);
    TestBed.resetTestingModule();
    expect(makeHostLabels(open('in_progress', 'me').el)).toEqual([]);
  });

  function openTeams(status: PartyStatus, meId: string, teams: boolean): { el: HTMLElement; moves: Array<{ userId: string; team: string }> } {
    const moves: Array<{ userId: string; team: string }> = [];
    const teamed = players.slice(0, 3).map((x, i) => ({ ...x, team: teams ? (i % 2 ? ('blue' as const) : ('red' as const)) : null }));
    const data: PlayersDialogData = {
      state: signal({ ...party(status), teams, players: teamed }),
      meId,
      isHost: signal(meId === 'host'),
      kick: () => undefined,
      makeHost: () => undefined,
      moveTeam: (move) => moves.push(move),
    };
    TestBed.configureTestingModule({
      imports: [PlayersDialogComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { config: {}, close: () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(PlayersDialogComponent);
    fixture.detectChanges();
    return { el: fixture.nativeElement, moves };
  }

  it('lets the host move players between teams in setup (a phone host arranging its board reaches them from the pill)', () => {
    const { el, moves } = openTeams('setup', 'host', true);
    const move = el.querySelector<HTMLButtonElement>('.js-team-move[aria-label="Move Maya to the Red team"]')!;
    expect(move).not.toBeNull();
    move.click();
    expect(moves).toEqual([{ userId: 'me', team: 'red' }]);
  });

  it('shows no team moves with teams off, to other players, or once the game is on', () => {
    const moveCount = (status: PartyStatus, meId: string, teams: boolean) => {
      const n = openTeams(status, meId, teams).el.querySelectorAll('.js-team-move').length;
      TestBed.resetTestingModule();
      return n;
    };
    expect(moveCount('setup', 'host', false)).toBe(0);
    expect(moveCount('setup', 'me', true)).toBe(0);
    expect(moveCount('in_progress', 'host', true)).toBe(0);
  });

  it('offers no removal to other players or once the game is over', () => {
    expect(removeLabels(open('setup', 'me').el)).toEqual([]);
    TestBed.resetTestingModule();
    expect(removeLabels(open('finished', 'host').el)).toEqual([]);
  });
});

describe('hostBlock', () => {
  it('lets an account player who is here take over, and says why anyone else cannot', () => {
    expect(hostBlock(p({}))).toBeNull();
    expect(hostBlock(p({ guest: true }))).toBe("Guests can't host");
    expect(hostBlock(p({ bot: { level: 'easy' } }))).toBe("Bots can't host");
    expect(hostBlock(p({ quit: true }))).toBe('Left the game');
    expect(hostBlock(p({ connected: false }))).toBe('Away right now');
    expect(hostBlock(p({ connected: false, away: true }))).toBe('Away right now');
  });
});

describe('HostPickerDialogComponent', () => {
  function open(list: PublicPlayer[]): { el: HTMLElement; picked: string[] } {
    const picked: string[] = [];
    const data: HostPickerData = {
      state: signal({
        roomCode: 'ABCD',
        adminUserId: 'me',
        status: 'in_progress',
        maxPlayers: 6,
        players: list,
        currentTurnUserId: null,
        calledNumbers: [],
        calls: [],
        winnerUserIds: [],
        turnEndsAt: null,
        yourLayout: [],
      }),
      meId: 'me',
      pick: (userId) => picked.push(userId),
    };
    TestBed.configureTestingModule({
      imports: [HostPickerDialogComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { config: {}, close: () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(HostPickerDialogComponent);
    fixture.detectChanges();
    return { el: fixture.nativeElement, picked };
  }

  it('lists everyone else: Make host for those who can, the reason for the rest', () => {
    const { el, picked } = open([
      p({ userId: 'me', displayName: 'Ben' }),
      p({ userId: 'maya', displayName: 'Maya' }),
      p({ userId: 'g', displayName: 'Sam', guest: true }),
      p({ userId: 'a', displayName: 'Ana', connected: false, away: true }),
    ]);
    const rows = Array.from(el.querySelectorAll('.prow')).map((r) => [
      r.querySelector('.prow__n')?.textContent?.trim(),
      (r.querySelector('.js-host-block') ?? r.querySelector('.js-pick-host'))?.textContent?.trim(),
    ]);
    expect(rows).toEqual([
      ['Maya', 'Make host'],
      ['Sam', "Guests can't host"],
      ['Ana', 'Away right now'],
    ]);
    el.querySelector<HTMLButtonElement>('.js-pick-host')!.click();
    expect(picked).toEqual(['maya']);
  });

  it('says so when nobody else is in the room', () => {
    const { el } = open([p({ userId: 'me', displayName: 'Ben' })]);
    expect(el.textContent).toContain('Nobody else is in the room yet.');
    expect(el.querySelector('.js-pick-host')).toBeNull();
  });
});
