import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PublicPartyState, PublicPlayer, TeamId } from '../../core/models';
import { TeamBoardsComponent, TeamBoardsData, teamBoardViews } from './team-boards.component';

const player = (userId: string, team: TeamId, extra: Partial<PublicPlayer> = {}): PublicPlayer => ({
  userId,
  displayName: userId.toUpperCase(),
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
  team,
  ...extra,
});

const board = (start: number) => Array.from({ length: 25 }, (_, i) => start + i);

function state(over: Partial<PublicPartyState> = {}): PublicPartyState {
  return {
    roomCode: 'ABCD',
    adminUserId: 'ann',
    status: 'in_progress',
    maxPlayers: 8,
    players: [player('ann', 'red'), player('bob', 'blue'), player('cat', 'red', { linesCompleted: 2 }), player('dan', 'red', { quit: true })],
    currentTurnUserId: 'ann',
    calledNumbers: [3, 7, 1],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    yourLayout: board(1),
    teams: true,
    yourTeammates: [
      { userId: 'cat', layout: board(1) },
      { userId: 'dan', layout: board(26) },
    ],
    ...over,
  };
}

describe('teamBoardViews', () => {
  it("marks each teammate's called numbers and names their lines", () => {
    const views = teamBoardViews(state(), 'ann');
    expect(views.map((v) => v.userId)).toEqual(['cat', 'dan']);
    const cat = views[0];
    expect(cat.size).toBe(5);
    expect(cat.lines).toBe(2);
    expect(cat.cells.filter((c) => c.hit).map((c) => c.n)).toEqual([1, 3, 7]);
    expect(cat.label).toBe("CAT's board: 2 of 5 lines. Marked: 1, 3, 7.");
    expect(views[1].label).toBe("DAN's board: 0 of 5 lines. Nothing marked yet. Quit this game.");
    expect(cat.seat).toBe(2);
  });

  it('a 6x6 room: six cells a row and six lines to win', () => {
    const six = (start: number) => Array.from({ length: 36 }, (_, i) => start + i);
    const s = state({ settings: { turnSeconds: 30, botSpeed: 'normal', hints: 'off', boardSize: 6 }, yourLayout: six(1), yourTeammates: [{ userId: 'cat', layout: six(1) }] });
    const [cat] = teamBoardViews(s, 'ann');
    expect(cat.size).toBe(6);
    expect(cat.cells.length).toBe(36);
    expect(cat.label).toBe("CAT's board: 2 of 6 lines. Marked: 1, 3, 7.");
  });

  it('shows nothing without boards from the server', () => {
    expect(teamBoardViews(null, 'ann')).toEqual([]);
    expect(teamBoardViews(state({ yourTeammates: undefined }), 'ann')).toEqual([]);
    expect(teamBoardViews(state({ yourTeammates: [] }), 'ann')).toEqual([]);
  });

  it('skips a board for someone no longer seated, and never shows my own', () => {
    const s = state({ yourTeammates: [{ userId: 'zed', layout: board(1) }, { userId: 'ann', layout: board(1) }] });
    expect(teamBoardViews(s, 'ann')).toEqual([]);
  });
});

describe('TeamBoardsComponent', () => {
  function open(s: PublicPartyState | null, meId = 'ann') {
    const live = signal(s);
    const data: TeamBoardsData = { state: live, meId };
    TestBed.configureTestingModule({
      imports: [TeamBoardsComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { config: {}, close: jasmine.createSpy('close') } },
      ],
    });
    const fixture = TestBed.createComponent(TeamBoardsComponent);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, live };
  }

  it('shows one slide per teammate with the team in the heading, and a swipe hint', () => {
    const { el } = open(state());
    expect(el.querySelector('.dialog__title')!.textContent).toBe('Red team boards');
    const slides = el.querySelectorAll('.js-team-board');
    expect(slides.length).toBe(2);
    expect(slides[0].querySelectorAll('.tb__board i').length).toBe(25);
    expect(slides[0].querySelectorAll('.tb__board i.h').length).toBe(3);
    expect(slides[0].querySelector('.js-team-lines')!.textContent!.trim()).toBe('2 of 5 lines');
    expect(slides[1].querySelector('.js-team-lines')!.textContent!.trim()).toBe('Quit · 0 of 5 lines');
    expect(el.querySelector('.tb__swipe')).not.toBeNull();
  });

  it('a 6x6 room shows 36 cells and "of 6 lines"', () => {
    const six = Array.from({ length: 36 }, (_, i) => i + 1);
    const { el } = open(state({ settings: { turnSeconds: 30, botSpeed: 'normal', hints: 'off', boardSize: 6 }, yourLayout: six, yourTeammates: [{ userId: 'cat', layout: six }] }));
    const slide = el.querySelector('.js-team-board')!;
    expect(slide.querySelectorAll('.tb__board i').length).toBe(36);
    expect(slide.querySelector('.js-team-lines')!.textContent!.trim()).toBe('2 of 6 lines');
  });

  it('follows each new call while open', () => {
    const { fixture, el, live } = open(state({ yourTeammates: [{ userId: 'cat', layout: board(1) }] }));
    expect(el.querySelector('.tb__swipe')).toBeNull();
    live.set(state({ calledNumbers: [3, 7, 1, 25], yourTeammates: [{ userId: 'cat', layout: board(1) }] }));
    fixture.detectChanges();
    expect(el.querySelectorAll('.js-team-board .tb__board i.h').length).toBe(4);
  });

  it('says so when there are no boards to show', () => {
    const { el } = open(state({ yourTeammates: undefined }));
    expect(el.querySelector('.js-team-none')).not.toBeNull();
    expect(el.querySelector('.js-team-board')).toBeNull();
  });
});
