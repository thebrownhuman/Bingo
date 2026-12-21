import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const recordGame = vi.fn();
vi.mock('../db/userStore', () => ({
  userStore: { recordGame: (...args: unknown[]) => recordGame(...args), hasGodMode: () => false },
}));

import { DAILY_LOCKED_ERROR, DEFAULT_TIMING, configureTiming, gameEngine, setGodModeCheck } from './game.engine';
import { partyStore } from '../party/party.store';
import { PATTERN_ERROR, SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR, describeSettingsChange } from '../party/room.settings';
import { ROOM_SNAPSHOT_VERSION, parseRoomSnapshot, snapshotBody } from '../party/room.snapshot';
import { toTvState } from '../tv/tv.state';
import { hintViewOf } from '../hints/hints';
import { fairHint, hintReason } from '../hints/fairHint';
import { GameRecord, PartyState, WIN_PATTERNS, WinPattern } from '../types';
import { goalOf, patternCells } from './win.pattern';

/**
 * Patterns: the host picks the winning shape in setup; a game is won when a
 * board's marked cells cover it, and every public count becomes pattern
 * cells marked.
 */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);

const notices = vi.fn();
let detachBots: () => void = () => {};

beforeEach(() => {
  detachBots = gameEngine.setBotDriver({ assertCapacity: () => {}, attach: () => {}, isPlaying: () => true });
  vi.useFakeTimers();
  recordGame.mockReset();
  notices.mockReset();
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
});

afterEach(() => {
  detachBots();
  setGodModeCheck(() => false);
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

function room(...others: string[]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id[0].toUpperCase() + id.slice(1), 'player');
  return party;
}

function setPattern(party: PartyState, pattern: WinPattern): void {
  gameEngine.updateSettings(party.roomCode, 'ann', { pattern });
}

/** Everyone sets the given board (by seat, in join order) and readies; the host starts. */
function start(party: PartyState, boards: number[][]): void {
  let i = 0;
  for (const p of party.players.values()) {
    gameEngine.setLayout(party.roomCode, p.userId, boards[i++ % boards.length]);
    gameEngine.setReady(party.roomCode, p.userId);
  }
  gameEngine.startGame(party.roomCode, party.adminUserId);
}

function callAll(party: PartyState, numbers: number[]): void {
  for (const n of numbers) {
    if (party.status !== 'in_progress') return;
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  }
}

function seen(party: PartyState, viewer: string): Record<string, number | null> {
  return Object.fromEntries(gameEngine.toPublicState(party, viewer).players.map((p) => [p.userId, p.linesCompleted]));
}

function recordOf(userId: string): GameRecord {
  const found = recordGame.mock.calls.find(([id]) => id === userId);
  if (!found) throw new Error(`no record for ${userId}`);
  return found[1] as GameRecord;
}

/** A board with `numbers` in the corners (in cell order 0, 4, 20, 24) and the rest filled in order. */
function cornersBoard(numbers: number[]): number[] {
  const corners = patternCells('corners', 5);
  const rest = ID25.filter((n) => !numbers.includes(n));
  const board = new Array<number>(25);
  let r = 0;
  for (let c = 0; c < 25; c++) {
    const at = corners.indexOf(c);
    board[c] = at >= 0 ? numbers[at] : rest[r++];
  }
  return board;
}

describe('Pattern setting', () => {
  it('is Classic by default: no pattern key in settings, state, TV or snapshot', () => {
    const party = room('bob');
    expect(party.settings).not.toHaveProperty('pattern');
    expect(gameEngine.toPublicState(party, 'bob').settings).not.toHaveProperty('pattern');
    expect(toTvState(party).settings).not.toHaveProperty('pattern');
    expect(snapshotBody(party).settings).not.toHaveProperty('pattern');
  });

  it('the host sets it; everyone else hears the pattern by name; Classic leaves no key', () => {
    const party = room('bob');
    const names: Record<WinPattern, string> = { classic: 'Classic', corners: 'Four corners', x: 'X', plus: 'Plus', frame: 'Frame' };
    for (const p of WIN_PATTERNS.filter((x) => x !== 'classic')) {
      setPattern(party, p);
      expect(party.settings.pattern).toBe(p);
      expect(gameEngine.toPublicState(party, 'bob').settings.pattern).toBe(p);
      expect(notices).toHaveBeenLastCalledWith(party.roomCode, `Ann set the pattern to ${names[p]}.`, ['bob']);
    }
    setPattern(party, 'classic');
    expect(party.settings).not.toHaveProperty('pattern');
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the pattern to Classic.', ['bob']);
  });

  it('goes with other settings in one change, and a no-op tells nobody', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { pattern: 'x', boardSize: 6, blind: true });
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off', boardSize: 6, blind: true, pattern: 'x' });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the board to 6x6 and the pattern to X and turned Blind on.', ['bob']);
    notices.mockReset();
    setPattern(party, 'x');
    expect(notices).not.toHaveBeenCalled();
  });

  it('a pattern change keeps everyone\'s board but un-readies them, so they can re-arrange for the new shape', () => {
    const party = room('bob');
    const everyoneReady = () => {
      for (const id of ['ann', 'bob']) {
        gameEngine.setLayout(party.roomCode, id, ID25);
        gameEngine.setReady(party.roomCode, id);
      }
    };
    const ready = () => [...party.players.values()].map((p) => p.ready);
    everyoneReady();
    setPattern(party, 'frame');
    expect(party.players.get('bob')!.layout).toEqual(ID25);
    expect(ready()).toEqual([false, false]);
    expect(() => gameEngine.startGame(party.roomCode, 'ann')).toThrow();
    // Setting the same pattern again, or anything else, leaves them ready.
    everyoneReady();
    setPattern(party, 'frame');
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 });
    expect(ready()).toEqual([true, true]);
    setPattern(party, 'classic');
    expect(ready()).toEqual([false, false]);
  });

  it('refuses an unknown value, a non-host, a game in progress and a daily room', () => {
    const party = room('bob');
    for (const bad of ['diamond', 1, null, true, {}, 'Corners']) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { pattern: bad })).toThrow(PATTERN_ERROR);
    }
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { pattern: 'x' })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    start(party, [ID25]);
    expect(() => setPattern(party, 'x')).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    const daily = gameEngine.createParty('zed', 'Zed', 'admin');
    daily.daily = { day: '2026-12-15', number: 1, ranked: true, seed: 1, playerId: 'zed', bots: [], order: ['zed'] };
    expect(() => gameEngine.updateSettings(daily.roomCode, 'zed', { pattern: 'corners' })).toThrow(DAILY_LOCKED_ERROR);
    expect(daily.settings).not.toHaveProperty('pattern');
  });

  it('stays for Play again and End game', () => {
    const party = room('bob');
    setPattern(party, 'corners');
    start(party, [ID25]);
    callAll(party, [1, 5, 21, 25]);
    expect(party.status).toBe('finished');
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.settings.pattern).toBe('corners');
    start(party, [ID25]);
    gameEngine.endGame(party.roomCode, 'ann');
    expect(party.settings.pattern).toBe('corners');
  });

  it('the notice text for each size is described from settings alone', () => {
    const base = { turnSeconds: 30 as const, botSpeed: 'normal' as const, hints: 'off' as const };
    expect(describeSettingsChange('Ava', base, { ...base, pattern: 'corners' })).toBe('Ava set the pattern to Four corners.');
    expect(describeSettingsChange('Ava', { ...base, pattern: 'frame' }, base)).toBe('Ava set the pattern to Classic.');
  });
});

describe('Pattern play', () => {
  for (const size of [5, 6] as const) {
    for (const pattern of WIN_PATTERNS.filter((p) => p !== 'classic')) {
      it(`${size}x${size} ${pattern}: progress is pattern cells; the game ends exactly when the pattern is complete`, () => {
        const id = size === 6 ? ID36 : ID25;
        const party = room('bob');
        gameEngine.updateSettings(party.roomCode, 'ann', { pattern, ...(size === 6 ? { boardSize: 6 } : {}) });
        // Ann plays the identity board; Bob the reversed one (same pattern numbers for these symmetric shapes, so call others first).
        const bobBoard = id.map((_, c) => id[(c + 1) % id.length]);
        start(party, [id, bobBoard]);
        const mine = patternCells(pattern, size).map((c) => id[c]);
        const goal = goalOf(size, pattern);
        expect(mine).toHaveLength(goal);
        callAll(party, mine.slice(0, goal - 1));
        expect(party.status).toBe('in_progress');
        expect(seen(party, 'ann')['ann']).toBe(goal - 1);
        expect(seen(party, 'bob')['ann']).toBe(goal - 1);
        callAll(party, [mine[goal - 1]]);
        expect(party.status).toBe('finished');
        expect(party.winnerUserIds).toContain('ann');
        expect(seen(party, 'bob')['ann']).toBe(goal);
      });
    }
  }

  it('Four corners: a full row is not a win (classic lines no longer count)', () => {
    const party = room('bob');
    setPattern(party, 'corners');
    start(party, [ID25, [...ID25].reverse()]);
    callAll(party, [1, 2, 3, 4, 5, 11, 12, 13, 14, 15]);
    expect(party.status).toBe('in_progress');
    expect(seen(party, 'ann')).toEqual({ ann: 2, bob: 2 });
  });

  it('co-winners: two boards completing the pattern on the same call both win', () => {
    const party = room('bob', 'cat');
    setPattern(party, 'corners');
    start(party, [cornersBoard([1, 2, 3, 4]), cornersBoard([4, 3, 2, 1]), cornersBoard([5, 6, 7, 8])]);
    callAll(party, [1, 2, 3, 4]);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['ann', 'bob']);
  });

  it('Teams: a teammate completing the pattern wins for the whole team', () => {
    const party = room('bob', 'cat', 'dan');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    setPattern(party, 'corners');
    // Ann, Cat on Red; Bob, Dan on Blue. Cat has 9..12 in the corners.
    start(party, [cornersBoard([1, 2, 3, 4]), cornersBoard([5, 6, 7, 8]), cornersBoard([9, 10, 11, 12]), cornersBoard([13, 14, 15, 16])]);
    callAll(party, [9, 10, 11, 12]);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['ann', 'cat']);
    expect(party.finisherUserIds).toEqual(['cat']);
  });

  it('Blind hides pattern progress like line counts, and shows it at the end', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { pattern: 'corners', blind: true });
    start(party, [cornersBoard([1, 2, 3, 4]), cornersBoard([5, 6, 7, 8])]);
    callAll(party, [1, 5, 2]);
    expect(seen(party, 'ann')).toEqual({ ann: 2, bob: null });
    expect(seen(party, 'bob')).toEqual({ ann: null, bob: 1 });
    expect(toTvState(party).players.map((p) => p.linesCompleted)).toEqual([null, null]);
    callAll(party, [6, 3, 7, 4]);
    expect(party.status).toBe('finished');
    expect(seen(party, 'bob')).toEqual({ ann: 4, bob: 3 });
  });

  it('records say pattern and keep pattern cells as lines; a Classic game\'s do not', () => {
    const party = room('bob');
    setPattern(party, 'corners');
    start(party, [cornersBoard([1, 2, 3, 4]), cornersBoard([5, 6, 7, 8])]);
    callAll(party, [1, 5, 2, 6, 3, 7, 4]);
    expect(recordOf('ann')).toMatchObject({ won: true, pattern: 'corners', lines: 4, calls: 7 });
    expect(recordOf('bob')).toMatchObject({ won: false, pattern: 'corners', lines: 3 });
    recordGame.mockReset();
    const classic = room('cat');
    start(classic, [ID25]);
    callAll(classic, ID25);
    expect(recordOf('ann')).not.toHaveProperty('pattern');
  });
});

describe('Pattern: restart snapshot', () => {
  it('a pattern room comes back with its pattern and its pattern counts', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { pattern: 'frame', boardSize: 6 });
    start(party, [ID36]);
    callAll(party, [1, 2, 3, 4, 5, 6, 7]);
    const body = JSON.parse(JSON.stringify(snapshotBody(party)));
    expect(body.settings.pattern).toBe('frame');
    const parsed = parseRoomSnapshot(wrap(body), party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.party.settings.pattern).toBe('frame');
    // Frame on 6x6: 1..6 is the top row, 7 starts the second row (on the frame too).
    expect(parsed.party.players.get('ann')!.linesCompleted).toBe(7);
  });

  it('an old snapshot (no pattern) is Classic, and a saved count above the line total is fine in Frame', () => {
    const party = room('bob');
    setPattern(party, 'frame');
    start(party, [ID25]);
    // 13 of the frame's 16 cells (all but 3, 11 and 15); in Classic only the bottom row would be a line.
    callAll(party, [1, 2, 4, 5, 6, 10, 16, 20, 21, 22, 23, 24, 25]);
    const body = JSON.parse(JSON.stringify(snapshotBody(party)));
    const parsed = parseRoomSnapshot(wrap(body), party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.party.players.get('ann')!.linesCompleted).toBe(13);
    delete body.settings.pattern;
    // Without the pattern, 13 is more than 5x5's 12 lines: such a file is refused rather than misread.
    expect(parseRoomSnapshot(wrap(body), party.roomCode).ok).toBe(false);
    delete body.players[0].linesCompleted;
    delete body.players[1].linesCompleted;
    const old = parseRoomSnapshot(wrap(body), party.roomCode);
    if (!old.ok) throw new Error(old.error);
    expect(old.party.settings).not.toHaveProperty('pattern');
    expect(old.party.players.get('ann')!.linesCompleted).toBe(1);
  });

  it('an unknown pattern rejects the file', () => {
    const party = room('bob');
    const body = JSON.parse(JSON.stringify(snapshotBody(party)));
    body.settings.pattern = 'diamond';
    expect(parseRoomSnapshot(wrap(body), party.roomCode).ok).toBe(false);
  });
});

describe('Pattern: hints', () => {
  it('the hint view carries the pattern (public), only in a pattern room', () => {
    const party = room('bob');
    start(party, [ID25]);
    expect(hintViewOf(party, 'ann')).not.toHaveProperty('pattern');
    gameEngine.closeParty(party);
    const p2 = room('cat');
    setPattern(p2, 'x');
    start(p2, [ID25]);
    expect(hintViewOf(p2, 'ann').pattern).toBe('x');
  });

  it('the reason speaks of pattern cells', () => {
    expect(hintReason(ID25, [1, 5], 21, 'corners')).toBe('marks a pattern cell (3 of 4)');
    expect(hintReason(ID25, [1, 5, 21], 25, 'corners')).toBe('wins the game');
    expect(hintReason(ID25, [], 2, 'corners')).toBe('keeps your options open');
    // Classic reasons are unchanged.
    expect(hintReason(ID25, [1, 2, 3, 4], 5)).toBe('completes your 1st line');
  });

  for (const pattern of WIN_PATTERNS.filter((p) => p !== 'classic')) {
    it(`${pattern}: the hint is a number on the asker's own pattern while one is left`, () => {
      const players = [
        { userId: 'ann', linesCompleted: 0, quit: false },
        { userId: 'bob', linesCompleted: 0, quit: false },
      ];
      const hint = fairHint({ holderId: 'ann', layout: ID25, calls: [], players, pattern }, { budgetMs: Infinity, maxSamples: 16 });
      const cells = patternCells(pattern, 5);
      expect(cells).toContain(ID25.indexOf(hint!.number));
    });
  }
});

function wrap(room: unknown): unknown {
  return { version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room };
}
