import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, TURN_GRACE_MS, TURN_TIMEOUT_MS, configureTiming, gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import { BOARD_SIZE_ERROR, SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR } from '../party/room.settings';
import { PartyState } from '../types';

/** Board size: the host picks 5x5 (default) or 6x6 in setup; everything else follows. */

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const ID25 = range(25);
const ID36 = range(36);
const REV36 = [...ID36].reverse();
/** 31..36 down the main diagonal, 1..30 everywhere else in order: 1..30 completes no row or column. */
const DIAG36 = (() => {
  const out: number[] = [];
  let next = 1;
  for (let cell = 0; cell < 36; cell++) out.push(cell % 7 === 0 ? 31 + cell / 7 : next++);
  return out;
})();

const notices = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  notices.mockReset();
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Ann hosts, Bob joins. */
function room(): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
  return party;
}

function sixRoom(): PartyState {
  const party = room();
  gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
  return party;
}

function start(party: PartyState, ann: number[], bob: number[]): void {
  gameEngine.setLayout(party.roomCode, 'ann', ann);
  gameEngine.setLayout(party.roomCode, 'bob', bob);
  for (const id of ['ann', 'bob']) gameEngine.setReady(party.roomCode, id);
  gameEngine.startGame(party.roomCode, 'ann');
}

function currentTurn(party: PartyState): string {
  return party.turnOrder[party.currentTurnIndex];
}

function call(party: PartyState, n: number): void {
  gameEngine.callNumber(party.roomCode, currentTurn(party), n);
}

describe('board size: 5x5 stays the default', () => {
  it('a new room is 5x5 and its settings leave the size out', () => {
    const party = room();
    expect(party.settings.boardSize).toBeUndefined();
    const pub = gameEngine.toPublicState(party, 'bob');
    expect('boardSize' in pub.settings).toBe(false);
    expect(pub.yourLayout).toHaveLength(25);
  });

  it('a 5x5 room refuses a 6x6 board and a number past 25', () => {
    const party = room();
    expect(() => gameEngine.setLayout(party.roomCode, 'ann', ID36)).toThrow('Board must contain each number 1-25 exactly once.');
    start(party, ID25, [...ID25].reverse());
    expect(() => call(party, 26)).toThrow('Number out of range.');
  });
});

describe('board size: the host picks 6x6 in setup', () => {
  it('switches the room to 6x6, clears every board and un-readies everyone', () => {
    const party = room();
    gameEngine.setLayout(party.roomCode, 'ann', ID25);
    gameEngine.setLayout(party.roomCode, 'bob', ID25);
    gameEngine.setReady(party.roomCode, 'bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
    expect(party.settings.boardSize).toBe(6);
    for (const p of party.players.values()) {
      expect(p.layout).toEqual(new Array(36).fill(null));
      expect(p.ready).toBe(false);
    }
    expect(gameEngine.toPublicState(party, 'bob').settings.boardSize).toBe(6);
    expect(gameEngine.toPublicState(party, 'bob').yourLayout).toHaveLength(36);
    expect(notices).toHaveBeenCalledWith(party.roomCode, 'Ann set the board to 6x6.', ['bob']);
  });

  it('back to 5x5 leaves the size out again, with 25-cell boards', () => {
    const party = sixRoom();
    gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 5 });
    expect('boardSize' in party.settings).toBe(false);
    expect(party.players.get('bob')!.layout).toHaveLength(25);
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the board to 5x5.', ['bob']);
  });

  it('picking the size the room already has keeps every board', () => {
    const party = sixRoom();
    gameEngine.setLayout(party.roomCode, 'bob', ID36);
    gameEngine.setReady(party.roomCode, 'bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6, turnSeconds: 60 });
    expect(party.players.get('bob')!.layout).toEqual(ID36);
    expect(party.players.get('bob')!.ready).toBe(true);
    expect(party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off', boardSize: 6 });
  });

  it('other settings changes keep a 6x6 room 6x6', () => {
    const party = sixRoom();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 });
    expect(party.settings.boardSize).toBe(6);
  });

  it('refuses unknown sizes, other players and a game in progress', () => {
    const party = room();
    for (const bad of [4, 7, '6', 6.5, null]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: bad })).toThrow(BOARD_SIZE_ERROR);
    }
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { boardSize: 6 })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    start(party, ID25, [...ID25].reverse());
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect(party.settings.boardSize).toBeUndefined();
  });

  it('someone joining a 6x6 room gets a 36-cell board', () => {
    const party = sixRoom();
    gameEngine.joinParty(party.roomCode, 'cy', 'Cy', 'player');
    expect(party.players.get('cy')!.layout).toEqual(new Array(36).fill(null));
  });
});

describe('board size: a 6x6 game', () => {
  it('takes boards of 1-36 only', () => {
    const party = sixRoom();
    expect(() => gameEngine.setLayout(party.roomCode, 'ann', ID25)).toThrow('Board must contain each number 1-36 exactly once.');
    expect(() => gameEngine.setLayout(party.roomCode, 'ann', [...ID36.slice(0, 35), 37])).toThrow('1-36');
    expect(() => gameEngine.setLayout(party.roomCode, 'ann', [...ID36.slice(0, 35), 1])).toThrow('1-36');
    gameEngine.setLayout(party.roomCode, 'ann', ID36);
    expect(party.players.get('ann')!.layout).toEqual(ID36);
  });

  it('shuffles a full 6x6 board and readies only a full one', () => {
    const party = sixRoom();
    expect(() => gameEngine.setReady(party.roomCode, 'ann')).toThrow('Fill every cell before marking ready.');
    gameEngine.randomizeLayout(party.roomCode, 'ann');
    expect([...party.players.get('ann')!.layout].sort((a, b) => a! - b!)).toEqual(ID36);
    gameEngine.setReady(party.roomCode, 'ann');
    expect(party.players.get('ann')!.ready).toBe(true);
  });

  it('calls run 1-36', () => {
    const party = sixRoom();
    start(party, ID36, REV36);
    expect(() => call(party, 37)).toThrow('Number out of range.');
    expect(() => call(party, 0)).toThrow('Number out of range.');
    call(party, 36);
    expect(party.calledNumbers).toEqual([36]);
  });

  it('5 lines do not win; the 6th does', () => {
    const party = sixRoom();
    // Ann reads 1..36 by rows: calling 1..30 gives her five full rows.
    start(party, ID36, DIAG36);
    for (let n = 1; n <= 30; n++) call(party, n);
    expect(party.players.get('ann')!.linesCompleted).toBe(5);
    expect(party.players.get('bob')!.linesCompleted).toBe(1);
    expect(party.status).toBe('in_progress');
    // 31 completes Ann's first column (1, 7, 13, 19, 25, 31) and her anti-diagonal (6, 11, 16, 21, 26, 31).
    call(party, 31);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['ann']);
    expect(party.players.get('ann')!.linesCompleted).toBe(7);
  });

  it('co-winners: both boards reach 6 lines on the same call', () => {
    const party = sixRoom();
    start(party, ID36, ID36);
    for (let n = 1; n <= 30; n++) call(party, n);
    expect(party.status).toBe('in_progress');
    call(party, 31);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['ann', 'bob']);
  });

  it('the turn timer auto-calls from 1-36', () => {
    const party = sixRoom();
    start(party, ID36, REV36);
    // Leave only 36 uncalled (straight onto the list: no wins are checked here).
    party.calledNumbers.push(...range(35));
    gameEngine.scheduleTurnTimer(party);
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS + 10);
    expect(party.calledNumbers).toContain(36);
    expect(party.calls.at(-1)).toMatchObject({ number: 36, auto: true });
  });

  it('Play again keeps the room 6x6 with empty 36-cell boards', () => {
    const party = sixRoom();
    start(party, ID36, REV36);
    for (let n = 1; party.status === 'in_progress'; n++) call(party, n);
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.settings.boardSize).toBe(6);
    for (const p of party.players.values()) expect(p.layout).toEqual(new Array(36).fill(null));
  });

  it('a 6x6 replay board is the 36-cell board as it ended', () => {
    const party = sixRoom();
    start(party, ID36, REV36);
    for (let n = 1; party.status === 'in_progress'; n++) call(party, n);
    expect(gameEngine.toPublicState(party, 'bob').yourReplay?.initialLayout).toEqual(REV36);
  });
});
