import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const recordGame = vi.fn();
vi.mock('../db/userStore', () => ({
  userStore: { recordGame: (...args: unknown[]) => recordGame(...args), hasGodMode: () => false },
}));

import { DAILY_LOCKED_ERROR, DEFAULT_TIMING, configureTiming, gameEngine, setGodModeCheck } from './game.engine';
import { countCompletedLines } from './board.util';
import { partyStore } from '../party/party.store';
import { BLIND_SETTING_ERROR, SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR } from '../party/room.settings';
import { canSeeLines, linesHidden } from '../party/blind';
import { toTvState } from '../tv/tv.state';
import { hintViewOf } from '../hints/hints';
import { GameRecord, PartyState } from '../types';

/**
 * Blind mode: while the game runs nobody sees anyone else's line count
 * (teammates excepted); everything shows once it is over. These tests pin,
 * viewer by viewer, exactly which counts each one receives.
 */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);
/** A board per seat, all different, so the counts differ as the calls go on. */
function boardFor(size: 5 | 6, i: number): number[] {
  const id = size === 6 ? ID36 : ID25;
  if (i === 0) return [...id];
  if (i === 1) return [...id].reverse();
  // Columns instead of rows: a different count again.
  return id.map((_, c) => id[(c % size) * size + Math.floor(c / size)]);
}

const notices = vi.fn();
let detachBots: () => void = () => {};

beforeEach(() => {
  // Bot seats without the bot service: the engine only needs a driver to seat them.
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

/** Ann hosts; the others join, in order. */
function room(...others: string[]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id[0].toUpperCase() + id.slice(1), 'player');
  return party;
}

function blindOn(party: PartyState): void {
  gameEngine.updateSettings(party.roomCode, 'ann', { blind: true });
}

/** Everyone sets a board and readies; the host starts. */
function start(party: PartyState, size: 5 | 6 = 5): void {
  let i = 0;
  for (const p of party.players.values()) {
    gameEngine.setLayout(party.roomCode, p.userId, boardFor(size, i++));
    gameEngine.setReady(party.roomCode, p.userId);
  }
  gameEngine.startGame(party.roomCode, party.adminUserId);
}

function callAll(party: PartyState, numbers: number[]): void {
  for (const n of numbers) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
}

/** Calls 1, 2, 3... (skipping called ones) until the game ends. */
function playOut(party: PartyState): void {
  for (let n = 1; party.status === 'in_progress'; n++) {
    if (!party.calledNumbers.includes(n)) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  }
}

/** Every count `viewer` receives in their state, by player. */
function seen(party: PartyState, viewer: string): Record<string, number | null> {
  return Object.fromEntries(gameEngine.toPublicState(party, viewer).players.map((p) => [p.userId, p.linesCompleted]));
}

/** The real counts, from each board. */
function actual(party: PartyState): Record<string, number> {
  return Object.fromEntries([...party.players.values()].map((p) => [p.userId, countCompletedLines(p.layout, party.calledNumbers)]));
}

/** `actual` with everyone but `keep` nulled: what a Blind viewer should get. */
function only(party: PartyState, ...keep: string[]): Record<string, number | null> {
  return Object.fromEntries(Object.entries(actual(party)).map(([id, n]) => [id, keep.includes(id) ? n : null]));
}

function recordOf(userId: string): GameRecord {
  const found = recordGame.mock.calls.find(([id]) => id === userId);
  if (!found) throw new Error(`no record for ${userId}`);
  return found[1] as GameRecord;
}

describe('Blind mode setting', () => {
  it('is off by default: no blind key anywhere, and every count shows mid-game', () => {
    const party = room('bob', 'cat');
    expect(party.settings).not.toHaveProperty('blind');
    expect(gameEngine.toPublicState(party, 'bob').settings).not.toHaveProperty('blind');
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6]);
    for (const viewer of ['ann', 'bob', 'cat']) expect(seen(party, viewer)).toEqual(actual(party));
    expect(toTvState(party).players.map((p) => p.linesCompleted)).toEqual(Object.values(actual(party)));
  });

  it('the host turns it on and off in setup; everyone else hears it; off leaves no key', () => {
    const party = room('bob');
    blindOn(party);
    expect(party.settings.blind).toBe(true);
    expect(gameEngine.toPublicState(party, 'bob').settings.blind).toBe(true);
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann turned Blind on.', ['bob']);
    gameEngine.updateSettings(party.roomCode, 'ann', { blind: false });
    expect(party.settings).not.toHaveProperty('blind');
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann turned Blind off.', ['bob']);
  });

  it('goes with other settings in one change', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { blind: true, turnSeconds: 15, boardSize: 6 });
    expect(party.settings).toEqual({ turnSeconds: 15, botSpeed: 'normal', hints: 'off', boardSize: 6, blind: true });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the turn limit to 15 seconds and the board to 6x6 and turned Blind on.', ['bob']);
  });

  it('goes with Speed: both flags stored and both switches told in one line', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true, blind: true });
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off', speed: true, blind: true });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann turned Speed on and turned Blind on.', ['bob']);
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: false });
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off', blind: true });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann turned Speed off.', ['bob']);
  });

  it('turning it on again changes nothing and tells nobody', () => {
    const party = room('bob');
    blindOn(party);
    notices.mockReset();
    blindOn(party);
    expect(party.settings.blind).toBe(true);
    expect(notices).not.toHaveBeenCalled();
  });

  it('refuses anything but true or false, a non-host, a game in progress and a daily room', () => {
    const party = room('bob');
    for (const bad of ['on', 1, null, 'true', {}]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { blind: bad })).toThrow(BLIND_SETTING_ERROR);
    }
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { blind: true })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    start(party);
    expect(() => blindOn(party)).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    const daily = gameEngine.createParty('zed', 'Zed', 'admin');
    daily.daily = { day: '2026-12-15', number: 1, ranked: true, seed: 1, playerId: 'zed', bots: [], order: ['zed'] };
    expect(() => gameEngine.updateSettings(daily.roomCode, 'zed', { blind: true })).toThrow(DAILY_LOCKED_ERROR);
    expect(daily.settings).not.toHaveProperty('blind');
  });

  it('stays on for Play again', () => {
    const party = room('bob');
    blindOn(party);
    start(party);
    playOut(party);
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.status).toBe('setup');
    expect(party.settings.blind).toBe(true);
  });
});

describe('Blind mode: who sees which line count', () => {
  for (const size of [5, 6] as const) {
    it(`${size}x${size}: each player gets only their own count while the game runs`, () => {
      const party = room('bob', 'cat');
      if (size === 6) gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
      blindOn(party);
      start(party, size);
      callAll(party, Array.from({ length: size * 2 }, (_, i) => i + 1));
      expect(Object.values(actual(party)).some((n) => n > 0)).toBe(true);
      expect(linesHidden(party)).toBe(true);
      expect(seen(party, 'ann')).toEqual(only(party, 'ann'));
      expect(seen(party, 'bob')).toEqual(only(party, 'bob'));
      expect(seen(party, 'cat')).toEqual(only(party, 'cat'));
      // Someone with no seat (a TV, '') sees nobody's.
      expect(seen(party, '')).toEqual(only(party));
      expect(seen(party, 'stranger')).toEqual(only(party));
      // Called numbers stay public.
      expect(gameEngine.toPublicState(party, 'bob').calledNumbers).toEqual(party.calledNumbers);
    });

    it(`${size}x${size}: everything shows once the game is over`, () => {
      const party = room('bob', 'cat');
      if (size === 6) gameEngine.updateSettings(party.roomCode, 'ann', { boardSize: 6 });
      blindOn(party);
      start(party, size);
      playOut(party);
      expect(party.status).toBe('finished');
      expect(linesHidden(party)).toBe(false);
      for (const viewer of ['ann', 'bob', 'cat', '']) expect(seen(party, viewer)).toEqual(actual(party));
      expect(toTvState(party).players.map((p) => p.linesCompleted)).toEqual(Object.values(actual(party)));
    });
  }

  it('no other count is anywhere in an opponent\'s serialised state', () => {
    const party = room('bob', 'cat');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const json = JSON.stringify(gameEngine.toPublicState(party, 'bob'));
    const counts = [...json.matchAll(/"linesCompleted":(null|\d+)/g)].map((m) => m[1]);
    expect(counts).toEqual(['null', String(actual(party)['bob']), 'null']);
    expect(json).not.toMatch(/yourTeammates|yourSuggestion/);
  });

  it('setup shows the zero counts (nothing to hide) and the setting itself', () => {
    const party = room('bob');
    blindOn(party);
    expect(seen(party, 'bob')).toEqual({ ann: 0, bob: 0 });
  });

  it('your own count is live from your board, even after a God mode swap no one else sees', () => {
    setGodModeCheck((id) => id === 'ann');
    const party = room('bob');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4]);
    // 5 sits at cell 24 on Bob's reversed board and cell 4 on Ann's: swap Ann's 5 into... her own row is
    // 1-5, so swapping 5 with 6 (cell 5) moves her nearly finished row's last cell away.
    const before = seen(party, 'ann')['ann'];
    gameEngine.swapOwnCells(party, 'ann', 4, 5);
    expect(seen(party, 'ann')['ann']).toBe(countCompletedLines(party.players.get('ann')!.layout, party.calledNumbers));
    expect(before).toBe(0);
    expect(seen(party, 'bob')['ann']).toBeNull();
  });

  it('a God mode holder\'s player list is blind like anyone\'s', () => {
    setGodModeCheck((id) => id === 'ann');
    const party = room('bob');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6]);
    expect(seen(party, 'ann')).toEqual(only(party, 'ann'));
  });

  it('a quitter keeps watching blind until the end, then sees everything', () => {
    const party = room('bob', 'cat');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6]);
    gameEngine.quitGame(party.roomCode, 'cat');
    expect(party.status).toBe('in_progress');
    expect(seen(party, 'cat')).toEqual(only(party, 'cat'));
    expect(seen(party, 'ann')).toEqual(only(party, 'ann'));
    playOut(party);
    expect(seen(party, 'cat')).toEqual(actual(party));
  });

  it('a bot seat gets exactly what a person in that seat would: its own count only', () => {
    const party = room('bob');
    const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'lethal');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7]);
    expect(seen(party, botUserId)).toEqual(only(party, botUserId));
  });

  it('a Blind game\'s records say so, and a normal game\'s do not', () => {
    const blind = room('bob');
    blindOn(blind);
    start(blind);
    playOut(blind);
    expect(recordOf('ann').blind).toBe(true);
    expect(recordOf('bob').blind).toBe(true);
    recordGame.mockReset();
    const normal = room('cat');
    start(normal);
    playOut(normal);
    expect(recordOf('ann')).not.toHaveProperty('blind');
    expect(recordOf('cat')).not.toHaveProperty('blind');
  });
});

describe('Blind mode with teams: teammates still see each other', () => {
  /** Ann and Cat on Red, Bob and Dan on Blue (join order). */
  function twoVsTwo(): PartyState {
    const party = room('bob', 'cat', 'dan');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    blindOn(party);
    return party;
  }

  it('each player gets their own and their teammates\' counts, never an opponent\'s', () => {
    const party = twoVsTwo();
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(seen(party, 'ann')).toEqual(only(party, 'ann', 'cat'));
    expect(seen(party, 'cat')).toEqual(only(party, 'ann', 'cat'));
    expect(seen(party, 'bob')).toEqual(only(party, 'bob', 'dan'));
    expect(seen(party, 'dan')).toEqual(only(party, 'bob', 'dan'));
    expect(seen(party, '')).toEqual(only(party));
    expect(toTvState(party).players.every((p) => p.linesCompleted === null)).toBe(true);
    // Boards follow the same rule as before: teammates only.
    expect(gameEngine.toPublicState(party, 'ann').yourTeammates?.map((b) => b.userId)).toEqual(['cat']);
  });

  it('a teammate\'s count is the public one (as of the last call), like their board', () => {
    setGodModeCheck((id) => id === 'cat');
    const party = twoVsTwo();
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6]);
    const stored = party.players.get('cat')!.linesCompleted;
    gameEngine.swapOwnCells(party, 'cat', 0, 24);
    expect(seen(party, 'ann')['cat']).toBe(stored);
  });

  it('a bot on a team sees its teammates\' counts, as a person there would', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'hard');
    // Ann Red, Bob Blue, the bot joins the smaller team: Red on a tie.
    expect(party.players.get(botUserId)!.team).toBe('red');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7]);
    expect(seen(party, botUserId)).toEqual(only(party, botUserId, 'ann'));
    expect(seen(party, 'bob')).toEqual(only(party, 'bob'));
  });

  it('everything shows at the end', () => {
    const party = twoVsTwo();
    start(party);
    playOut(party);
    for (const viewer of ['ann', 'bob', 'cat', 'dan', '']) expect(seen(party, viewer)).toEqual(actual(party));
  });

  it('canSeeLines: a teammate yes, an opponent no, a seat-less viewer no', () => {
    const party = twoVsTwo();
    start(party);
    const p = (id: string) => party.players.get(id)!;
    expect(canSeeLines(party, 'ann', p('cat'))).toBe(true);
    expect(canSeeLines(party, 'ann', p('bob'))).toBe(false);
    expect(canSeeLines(party, '', p('bob'))).toBe(false);
    expect(canSeeLines(party, 'ann', p('ann'))).toBe(true);
  });
});

describe('Blind mode: hints see only what the asker sees', () => {
  it('the hint view nulls the counts the asker can\'t see', () => {
    const party = room('bob', 'cat');
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7, 8]);
    const view = hintViewOf(party, 'bob');
    const lines = Object.fromEntries(view.players.map((p) => [p.userId, p.linesCompleted]));
    expect(lines).toEqual({ ann: null, bob: party.players.get('bob')!.linesCompleted, cat: null });
  });

  it('in teams, the asker\'s teammates count; opponents don\'t', () => {
    const party = room('bob', 'cat', 'dan');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    blindOn(party);
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6, 7, 8]);
    const lines = Object.fromEntries(hintViewOf(party, 'ann').players.map((p) => [p.userId, p.linesCompleted]));
    expect(lines).toEqual({ ann: party.players.get('ann')!.linesCompleted, bob: null, cat: party.players.get('cat')!.linesCompleted, dan: null });
  });

  it('outside Blind mode the hint view is unchanged: every count', () => {
    const party = room('bob');
    start(party);
    callAll(party, [1, 2, 3, 4, 5, 6]);
    expect(hintViewOf(party, 'bob').players.every((p) => typeof p.linesCompleted === 'number')).toBe(true);
  });
});
