import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const recordGame = vi.fn();
vi.mock('../db/userStore', () => ({
  userStore: { recordGame: (...args: unknown[]) => recordGame(...args) },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine, setGodModeCheck } from './game.engine';
import { partyStore } from '../party/party.store';
import { SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR } from '../party/room.settings';
import { SeriesResult } from '../party/series';
import {
  TEAMS_EMPTY_ERROR,
  TEAMS_MIXED_ERROR,
  TEAMS_OFF_ERROR,
  TEAMS_SETTING_ERROR,
  TEAM_MOVE_ERROR,
  boardAtLastCall,
  teamTurnOrder,
} from '../../../shared/src/party/teams';
import { GameRecord, PartyState, TeamId } from '../types';

/** Teams mode: two teams, first teammate to finish wins for the team, teammates see each other's boards. */

/** Calling 1..21 in order gives this board 5 lines on call 21 (rows 1-4 and column 1). */
const WINS = Array.from({ length: 25 }, (_, i) => i + 1);
/** 22-25 sit on four diagonal cells, blocking 9 of the 12 lines: calling 1..21 never wins it. */
const LOSES = (() => {
  const blockers = new Map([[0, 22], [6, 23], [18, 24], [24, 25]]);
  let next = 1;
  return Array.from({ length: 25 }, (_, i) => blockers.get(i) ?? next++);
})();
/** Another losing board, distinct from LOSES (rows reversed), so boards can be told apart in the state. */
const LOSES_2 = [...LOSES.slice(20), ...LOSES.slice(15, 20), ...LOSES.slice(10, 15), ...LOSES.slice(5, 10), ...LOSES.slice(0, 5)];

const notices = vi.fn();
const seriesEnded = vi.fn<(result: SeriesResult) => void>();
let unsubscribe: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  recordGame.mockReset();
  notices.mockReset();
  seriesEnded.mockReset();
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
  unsubscribe = gameEngine.onSeriesEnded(seriesEnded);
});

afterEach(() => {
  unsubscribe();
  setGodModeCheck(() => false);
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Ann hosts; the others join, in order. */
function room(...others: string[]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id[0].toUpperCase() + id.slice(1), 'player');
  return party;
}

function teamsOn(party: PartyState): void {
  gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
}

function move(party: PartyState, userId: string, team: TeamId): void {
  gameEngine.updateSettings(party.roomCode, 'ann', { teamMove: { userId, team } });
}

function teamOf(party: PartyState, userId: string): TeamId | null {
  return gameEngine.toPublicState(party, 'ann').players.find((p) => p.userId === userId)?.team ?? null;
}

/** Everyone sets a board (the named ones `WINS`, the rest losing boards) and readies; the host starts. */
function start(party: PartyState, winners: string[] = []): void {
  let i = 0;
  for (const p of party.players.values()) {
    gameEngine.setLayout(party.roomCode, p.userId, winners.includes(p.userId) ? WINS : i++ % 2 === 0 ? LOSES : LOSES_2);
    gameEngine.setReady(party.roomCode, p.userId);
  }
  gameEngine.startGame(party.roomCode, party.adminUserId);
}

/** Calls 1, 2, 3... on whoever's turn it is until the game ends. */
function playOut(party: PartyState): void {
  for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
}

function call(party: PartyState, n: number): void {
  gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
}

/** The history record written for `userId` in this game. */
function recordOf(userId: string): GameRecord {
  const found = recordGame.mock.calls.find(([id]) => id === userId);
  if (!found) throw new Error(`no record for ${userId}`);
  return found[1] as GameRecord;
}

/** A 2 v 2: Ann and Cat on Red, Bob and Dan on Blue (join order). */
function twoVsTwo(): PartyState {
  const party = room('bob', 'cat', 'dan');
  teamsOn(party);
  return party;
}

describe('teams setting', () => {
  it('is off by default: no teams in the public state', () => {
    const party = room('bob');
    const state = gameEngine.toPublicState(party, 'bob');
    expect(state.teams).toBe(false);
    expect(state.players.every((p) => p.team === null)).toBe(true);
    expect(state.yourTeammates).toBeUndefined();
  });

  it('turning it on splits the seats Red, Blue, Red, Blue in join order, and the room hears it', () => {
    const party = room('bob', 'cat', 'dan');
    teamsOn(party);
    expect(gameEngine.toPublicState(party, 'bob').teams).toBe(true);
    expect(['ann', 'bob', 'cat', 'dan'].map((id) => teamOf(party, id))).toEqual(['red', 'blue', 'red', 'blue']);
    expect(notices).toHaveBeenCalledWith(party.roomCode, 'Ann turned teams on.', ['bob', 'cat', 'dan']);
  });

  it('turning it off clears every team', () => {
    const party = twoVsTwo();
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'off' });
    const state = gameEngine.toPublicState(party, 'ann');
    expect(state.teams).toBe(false);
    expect(state.players.every((p) => p.team === null)).toBe(true);
    expect([...party.players.values()].every((p) => p.team === undefined)).toBe(true);
  });

  it('the host moves a seat to the other team; everyone else hears it', () => {
    const party = twoVsTwo();
    move(party, 'cat', 'blue');
    expect(teamOf(party, 'cat')).toBe('blue');
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann moved Cat to the Blue team.', ['bob', 'cat', 'dan']);
  });

  it('a shuffle splits the room evenly (sizes differ by at most one)', () => {
    for (const others of [['bob', 'cat', 'dan'], ['bob', 'cat', 'dan', 'eve']]) {
      const party = room(...others);
      teamsOn(party);
      for (let i = 0; i < 10; i++) {
        gameEngine.updateSettings(party.roomCode, 'ann', { shuffleTeams: true });
        const teams = gameEngine.toPublicState(party, 'ann').players.map((p) => p.team);
        const red = teams.filter((t) => t === 'red').length;
        const blue = teams.filter((t) => t === 'blue').length;
        expect(red + blue).toBe(others.length + 1);
        expect(Math.abs(red - blue)).toBeLessThanOrEqual(1);
      }
      gameEngine.closeParty(party);
    }
  });

  it('someone who joins later goes to the smaller team, Red on a tie', () => {
    const party = room('bob', 'cat');
    teamsOn(party); // Ann red, Bob blue, Cat red
    gameEngine.joinParty(party.roomCode, 'dan', 'Dan', 'player');
    expect(teamOf(party, 'dan')).toBe('blue');
    gameEngine.joinParty(party.roomCode, 'eve', 'Eve', 'player');
    expect(teamOf(party, 'eve')).toBe('red');
    move(party, 'eve', 'blue'); // red 2, blue 3
    gameEngine.joinParty(party.roomCode, 'fay', 'Fay', 'player');
    expect(teamOf(party, 'fay')).toBe('red');
  });

  it('only the host changes teams, and only in setup', () => {
    const party = twoVsTwo();
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { teams: 'off' })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { shuffleTeams: true })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { teamMove: { userId: 'bob', team: 'red' } })).toThrow(
      SETTINGS_HOST_ONLY_ERROR
    );
    start(party);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'off' })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect(() => move(party, 'bob', 'red')).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect(teamOf(party, 'bob')).toBe('blue');
  });

  it('refuses unknown values, a move to nowhere, and team changes mixed with other settings', () => {
    const party = twoVsTwo();
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'yes' })).toThrow(TEAMS_SETTING_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teams: true })).toThrow(TEAMS_SETTING_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { shuffleTeams: 'please' })).toThrow(TEAMS_SETTING_ERROR);
    expect(() => move(party, 'bob', 'green' as TeamId)).toThrow(TEAM_MOVE_ERROR);
    expect(() => move(party, 'nobody', 'red')).toThrow(TEAM_MOVE_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teamMove: 'bob' })).toThrow(TEAM_MOVE_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'off', turnSeconds: 15 })).toThrow(TEAMS_MIXED_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { shuffleTeams: true, teams: 'on' })).toThrow(TEAMS_MIXED_ERROR);
    expect(party.settings.turnSeconds).toBe(30);
    expect(['ann', 'bob', 'cat', 'dan'].map((id) => teamOf(party, id))).toEqual(['red', 'blue', 'red', 'blue']);
  });

  it('a move or a shuffle needs teams on', () => {
    const party = room('bob');
    expect(() => move(party, 'bob', 'red')).toThrow(TEAMS_OFF_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { shuffleTeams: true })).toThrow(TEAMS_OFF_ERROR);
  });

  it('other settings still change as before while teams are on', () => {
    const party = twoVsTwo();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 });
    expect(party.settings.turnSeconds).toBe(60);
    expect(teamOf(party, 'bob')).toBe('blue');
  });

  it('teams stay for Play again', () => {
    const party = twoVsTwo();
    move(party, 'dan', 'red');
    start(party, ['ann']);
    playOut(party);
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.status).toBe('setup');
    expect(['ann', 'bob', 'cat', 'dan'].map((id) => teamOf(party, id))).toEqual(['red', 'blue', 'red', 'red']);
    expect(gameEngine.toPublicState(party, 'ann').finisherUserIds).toEqual([]);
  });
});

describe('teams: starting', () => {
  it('refuses to start while a team is empty', () => {
    const party = twoVsTwo();
    move(party, 'bob', 'red');
    move(party, 'dan', 'red');
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, WINS);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    expect(() => gameEngine.startGame(party.roomCode, 'ann')).toThrow(TEAMS_EMPTY_ERROR);
    expect(party.status).toBe('setup');
  });

  it('auto-start does not count down while a team is empty, and does once both have someone', () => {
    const party = room('bob');
    teamsOn(party);
    move(party, 'bob', 'red');
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, WINS);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.publishStateChange(party);
    expect(gameEngine.autoStartAt(party.roomCode)).toBeNull();
    move(party, 'bob', 'blue');
    gameEngine.publishStateChange(party);
    expect(gameEngine.autoStartAt(party.roomCode)).not.toBeNull();
  });

  it('a team change during the countdown starts it again from the full time', () => {
    const party = twoVsTwo();
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, WINS);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.publishStateChange(party);
    const first = gameEngine.autoStartAt(party.roomCode);
    vi.advanceTimersByTime(2_000);
    move(party, 'cat', 'blue');
    gameEngine.publishStateChange(party);
    expect(gameEngine.autoStartAt(party.roomCode)).toBe((first ?? 0) + 2_000);
  });

  it('allows an uneven split (3 v 1)', () => {
    const party = twoVsTwo();
    move(party, 'bob', 'red');
    start(party);
    expect(party.status).toBe('in_progress');
  });

  it('turns alternate teams: Red, Blue, Red, Blue in a 2 v 2', () => {
    for (let i = 0; i < 10; i++) {
      const party = twoVsTwo();
      start(party);
      const teams = party.turnOrder.map((id) => party.players.get(id)!.team);
      expect(teams[0]).not.toBe(teams[1]);
      expect(teams[0]).toBe(teams[2]);
      expect(teams[1]).toBe(teams[3]);
      expect(new Set(party.turnOrder).size).toBe(4);
      gameEngine.closeParty(party);
    }
  });

  it('the bigger team goes first in an uneven split, so it still alternates (3 v 2: R B R B R)', () => {
    const party = room('bob', 'cat', 'dan', 'eve'); // red: ann cat eve; blue: bob dan
    teamsOn(party);
    start(party);
    expect(party.turnOrder.map((id) => party.players.get(id)!.team)).toEqual(['red', 'blue', 'red', 'blue', 'red']);
  });

  it('keeps each team in a random order (the teams module interleaves whatever the shuffle gives)', () => {
    const party = room('bob', 'cat', 'dan');
    teamsOn(party);
    const reverse = <T>(items: T[]): T[] => [...items].reverse();
    // Even teams: the shuffled pair [red, blue] reversed puts Blue first.
    expect(teamTurnOrder(party, reverse)).toEqual(['dan', 'cat', 'bob', 'ann']);
  });
});

describe('teams: winning', () => {
  it('the first teammate to finish wins for the whole team; the other team loses', () => {
    const party = twoVsTwo();
    start(party, ['ann']);
    playOut(party);
    expect(party.winnerUserIds).toEqual(['ann', 'cat']);
    const state = gameEngine.toPublicState(party, 'bob');
    expect(state.winnerUserIds).toEqual(['ann', 'cat']);
    expect(state.finisherUserIds).toEqual(['ann']);
  });

  it('each player on the winning team gets a win in their history, not a co-win', () => {
    const party = twoVsTwo();
    start(party, ['cat']);
    playOut(party);
    expect(recordOf('ann')).toMatchObject({ won: true, coWin: false, winners: ['Ann', 'Cat'] });
    expect(recordOf('cat')).toMatchObject({ won: true, coWin: false });
    expect(recordOf('bob')).toMatchObject({ won: false, coWin: false });
    expect(recordOf('dan')).toMatchObject({ won: false, coWin: false });
  });

  it('finishers on both teams on the same call: both teams win, a draw (a co-win for everyone)', () => {
    const party = twoVsTwo();
    start(party, ['ann', 'bob']);
    playOut(party);
    expect(party.winnerUserIds).toEqual(['ann', 'bob', 'cat', 'dan']);
    expect(gameEngine.toPublicState(party, 'ann').finisherUserIds).toEqual(['ann', 'bob']);
    for (const id of ['ann', 'bob', 'cat', 'dan']) expect(recordOf(id)).toMatchObject({ won: true, coWin: true });
  });

  it('two finishers on the same team: one team win, not a co-win', () => {
    const party = twoVsTwo();
    start(party, ['ann', 'cat']);
    playOut(party);
    expect(party.winnerUserIds).toEqual(['ann', 'cat']);
    expect(gameEngine.toPublicState(party, 'ann').finisherUserIds).toEqual(['ann', 'cat']);
    expect(recordOf('ann')).toMatchObject({ won: true, coWin: false });
  });

  it('a teammate who quit does not share the win (their loss was written when they left)', () => {
    const party = room('bob', 'cat', 'dan', 'eve'); // red: ann cat eve; blue: bob dan
    teamsOn(party);
    start(party, ['ann']);
    gameEngine.quitGame(party.roomCode, 'eve');
    playOut(party);
    expect(party.winnerUserIds).toEqual(['ann', 'cat']);
    expect(recordGame.mock.calls.filter(([id]) => id === 'eve')).toHaveLength(1);
    expect(recordOf('eve')).toMatchObject({ won: false, quit: true });
  });

  it('when every player of one team quits, the other team wins by default (nobody finished)', () => {
    const party = twoVsTwo();
    start(party);
    gameEngine.quitGame(party.roomCode, 'bob');
    expect(party.status).toBe('in_progress');
    gameEngine.kickPlayer(party.roomCode, 'ann', 'dan');
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['ann', 'cat']);
    expect(gameEngine.toPublicState(party, 'ann').finisherUserIds).toEqual([]);
  });

  it('outside teams, winners are exactly who finished, as before', () => {
    const party = room('bob', 'cat');
    start(party, ['ann', 'cat']);
    playOut(party);
    expect(party.winnerUserIds).toEqual(['ann', 'cat']);
    expect(gameEngine.toPublicState(party, 'bob').finisherUserIds).toEqual(['ann', 'cat']);
    expect(recordOf('ann')).toMatchObject({ won: true, coWin: true });
  });

  it('a series counts per player: every member of the winning team gets the point', () => {
    const party = twoVsTwo();
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    start(party, ['ann']);
    playOut(party);
    const scores = Object.fromEntries(gameEngine.toPublicState(party, 'ann').series!.scores.map((s) => [s.userId, s.points]));
    expect(scores).toEqual({ ann: 1, cat: 1, bob: 0, dan: 0 });
    gameEngine.restartGame(party.roomCode, 'ann');
    start(party, ['cat']);
    playOut(party);
    expect(seriesEnded).toHaveBeenCalledTimes(1);
    expect(seriesEnded.mock.calls[0][0].championUserIds.sort()).toEqual(['ann', 'cat']);
  });
});

describe('teams: who sees which boards', () => {
  it('teammates see each other\'s boards during the game; opponents never get them', () => {
    const party = twoVsTwo();
    start(party);
    call(party, 1);
    const layouts = Object.fromEntries([...party.players.values()].map((p) => [p.userId, [...p.layout]]));
    const team = { ann: 'cat', cat: 'ann', bob: 'dan', dan: 'bob' } as const;
    for (const [viewer, mate] of Object.entries(team)) {
      const state = gameEngine.toPublicState(party, viewer);
      expect(state.yourTeammates).toEqual([{ userId: mate, layout: layouts[mate] }]);
      // No opponent's board anywhere in what this player receives.
      const json = JSON.stringify(state);
      for (const [other, layout] of Object.entries(layouts)) {
        if (other === viewer || other === mate) continue;
        expect(json).not.toContain(JSON.stringify(layout));
      }
    }
  });

  it('with three on a team, each sees both teammates and no opponent', () => {
    const party = room('bob', 'cat', 'dan', 'eve'); // red: ann cat eve; blue: bob dan
    teamsOn(party);
    start(party);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates?.map((t) => t.userId)).toEqual(['ann', 'eve']);
    expect(gameEngine.toPublicState(party, 'dan').yourTeammates?.map((t) => t.userId)).toEqual(['bob']);
  });

  it('nobody gets teammate boards in setup, outside teams, as a stranger (a TV) or as a bot', () => {
    const party = twoVsTwo();
    expect(gameEngine.toPublicState(party, 'ann').yourTeammates).toBeUndefined();
    start(party);
    expect(gameEngine.toPublicState(party, '').yourTeammates).toBeUndefined();
    expect(gameEngine.toPublicState(party, 'stranger').yourTeammates).toBeUndefined();
    gameEngine.closeParty(party);

    const plain = room('bob');
    start(plain);
    expect(gameEngine.toPublicState(plain, 'ann').yourTeammates).toBeUndefined();
  });

  it('a bot seat sees its teammates\' boards like a person in that seat, never an opponent\'s', () => {
    const party = room('bob');
    teamsOn(party);
    gameEngine.joinParty(party.roomCode, 'bot-1', 'Bot 1', 'player', { bot: 'easy' }); // red
    gameEngine.joinParty(party.roomCode, 'bot-2', 'Bot 2', 'player', { bot: 'easy' }); // blue
    start(party);
    // Team-aware bots play for the team: a bot gets what a person in its seat gets.
    expect(gameEngine.toPublicState(party, 'bot-1').yourTeammates?.map((t) => t.userId)).toEqual(['ann']);
    expect(gameEngine.toPublicState(party, 'bot-2').yourTeammates?.map((t) => t.userId)).toEqual(['bob']);
    // The person on the bot's team sees the bot's board.
    expect(gameEngine.toPublicState(party, 'ann').yourTeammates?.map((t) => t.userId)).toEqual(['bot-1']);
  });

  it('teammates still see each other on the results screen', () => {
    const party = twoVsTwo();
    start(party, ['ann']);
    playOut(party);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates?.map((t) => t.userId)).toEqual(['ann']);
    expect(gameEngine.toPublicState(party, 'bob').yourTeammates?.map((t) => t.userId)).toEqual(['dan']);
  });

  it('a God mode holder in a teams game still sees only their teammates\' boards', () => {
    setGodModeCheck(() => true);
    const party = twoVsTwo();
    start(party);
    party.players.get('ann')!.godModeOn = true;
    const state = gameEngine.toPublicState(party, 'ann');
    expect(state.yourGodMode).toEqual({ on: true });
    expect(state.yourTeammates?.map((t) => t.userId)).toEqual(['cat']);
    const json = JSON.stringify(state);
    for (const id of ['bob', 'dan']) expect(json).not.toContain(JSON.stringify(party.players.get(id)!.layout));
  });

  it('a God mode swap shows to the teammate only after the next call, like the public line count', () => {
    const party = twoVsTwo();
    start(party);
    call(party, 1);
    const before = [...party.players.get('ann')!.layout];
    gameEngine.swapOwnCells(party, 'ann', 0, 24);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates).toEqual([{ userId: 'ann', layout: before }]);
    call(party, 2);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates).toEqual([{ userId: 'ann', layout: party.players.get('ann')!.layout }]);
  });

  it('boardAtLastCall undoes only the swaps made since the last call, newest first', () => {
    const party = twoVsTwo();
    start(party);
    const ann = party.players.get('ann')!;
    const start0 = [...ann.layout];
    gameEngine.swapOwnCells(party, 'ann', 0, 1); // before the first call
    call(party, 1);
    const afterFirst = [...ann.layout];
    gameEngine.swapOwnCells(party, 'ann', 1, 2);
    gameEngine.swapOwnCells(party, 'ann', 2, 3);
    expect(start0).not.toEqual(afterFirst);
    expect(boardAtLastCall(ann, party.calls.length)).toEqual(afterFirst);
    expect(boardAtLastCall(ann, 0)).toEqual(start0);
  });
});

describe('teams on a 6x6 board', () => {
  const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);
  /** 31..36 down the main diagonal, 1..30 everywhere else in order: calling 1..30 completes no row or column. */
  const DIAG36 = (() => {
    const out: number[] = [];
    let next = 1;
    for (let cell = 0; cell < 36; cell++) out.push(cell % 7 === 0 ? 31 + cell / 7 : next++);
    return out;
  })();

  /** A 2 v 2 on 6x6 (Ann and Cat Red, Bob and Dan Blue); Ann's board wins on call 31, the rest never by then. */
  function sixGame(): PartyState {
    const party = twoVsTwo();
    gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, p.userId === 'ann' ? [...ID36] : p.userId === 'bob' ? [...DIAG36].reverse() : [...DIAG36]);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    return party;
  }

  it('the board size and teams are set apart: changing one keeps the other', () => {
    const party = twoVsTwo();
    gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
    expect([teamOf(party, 'ann'), teamOf(party, 'bob'), teamOf(party, 'cat'), teamOf(party, 'dan')]).toEqual(['red', 'blue', 'red', 'blue']);
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'off' });
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    expect(party.settings.boardSize).toBe(6);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'off', boardSize: 5 })).toThrow(TEAMS_MIXED_ERROR);
  });

  it('teammates see the 36-cell board; opponents never get it', () => {
    const party = sixGame();
    call(party, 1);
    const ann = gameEngine.toPublicState(party, 'cat').yourTeammates!;
    expect(ann).toEqual([{ userId: 'ann', layout: ID36 }]);
    expect(JSON.stringify(gameEngine.toPublicState(party, 'bob'))).not.toContain(JSON.stringify(ID36));
  });

  it('five lines are not enough; the sixth wins for the whole team', () => {
    const party = sixGame();
    for (let n = 1; n <= 30; n++) call(party, n);
    expect(party.players.get('ann')!.linesCompleted).toBe(5);
    expect(party.status).toBe('in_progress');
    call(party, 31);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['ann', 'cat']);
    expect(party.finisherUserIds).toEqual(['ann']);
  });

  it('a God mode swap on a 6x6 board stays hidden from the teammate until the next call', () => {
    const party = sixGame();
    call(party, 1);
    gameEngine.swapOwnCells(party, 'ann', 0, 35);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates).toEqual([{ userId: 'ann', layout: ID36 }]);
    call(party, 2);
    expect(gameEngine.toPublicState(party, 'cat').yourTeammates).toEqual([{ userId: 'ann', layout: party.players.get('ann')!.layout }]);
  });
});
