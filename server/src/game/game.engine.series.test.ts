import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import { SETTINGS_EMPTY_ERROR, SETTINGS_HOST_ONLY_ERROR, SETTINGS_SETUP_ONLY_ERROR } from '../party/room.settings';
import { MAX_SERIES_SCORES, SERIES_LOCKED_ERROR, SERIES_SETTING_ERROR, SeriesResult, recordSeriesGame } from '../party/series';
import { PartyState, PlayerState, SeriesState } from '../types';

/** Series play: best of 3 / best of 5 across rematches, with a running score and a crown. */

/** Calling 1..21 in order gives this board 5 lines on call 21 (rows 1-4 and column 1). */
const WINS = Array.from({ length: 25 }, (_, i) => i + 1);
/** 22-25 sit on four diagonal cells, blocking 9 of the 12 lines: calling 1..21 never wins it. */
const LOSES = (() => {
  const blockers = new Map([[0, 22], [6, 23], [18, 24], [24, 25]]);
  let next = 1;
  return Array.from({ length: 25 }, (_, i) => blockers.get(i) ?? next++);
})();

const notices = vi.fn();
const seriesEnded = vi.fn<(result: SeriesResult) => void>();
let unsubscribe: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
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
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Ann hosts; the others join. */
function room(...others: string[]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id[0].toUpperCase() + id.slice(1), 'player');
  return party;
}

/** Plays one game in which exactly `winners` get BINGO (on call 21). Leaves the room on the results screen. */
function play(party: PartyState, winners: string[]): void {
  for (const p of party.players.values()) {
    gameEngine.setLayout(party.roomCode, p.userId, winners.includes(p.userId) ? WINS : LOSES);
    gameEngine.setReady(party.roomCode, p.userId);
  }
  gameEngine.startGame(party.roomCode, party.adminUserId);
  for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  expect([...party.winnerUserIds].sort()).toEqual([...winners].sort());
}

function again(party: PartyState): void {
  gameEngine.restartGame(party.roomCode, party.adminUserId);
}

function score(party: PartyState, forUserId = 'ann'): Record<string, number> {
  const series = gameEngine.toPublicState(party, forUserId).series;
  return Object.fromEntries((series?.scores ?? []).map((s) => [s.userId, s.points]));
}

describe('series setting', () => {
  it('is off by default: no series in the public state', () => {
    const party = room('bob');
    expect(party.series ?? null).toBeNull();
    expect(gameEngine.toPublicState(party, 'bob').series).toBeNull();
  });

  it('the host picks best of 3 or best of 5; everyone sees the empty table with a 0 for each seat', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    expect(gameEngine.toPublicState(party, 'bob').series).toEqual({
      bestOf: 3,
      target: 2,
      games: 0,
      championUserIds: [],
      scores: [
        { userId: 'ann', displayName: 'Ann', points: 0, left: false, guest: false, bot: false },
        { userId: 'bob', displayName: 'Bob', points: 0, left: false, guest: false, bot: false },
      ],
    });
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    expect(gameEngine.toPublicState(party, 'bob').series).toMatchObject({ bestOf: 5, target: 3 });
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off' });
    expect(gameEngine.toPublicState(party, 'bob').series).toBeNull();
  });

  it('leaves the turn limit and bot speed alone, and they can change in the same call', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3', turnSeconds: 15 });
    expect(party.settings).toEqual({ turnSeconds: 15, botSpeed: 'normal', hints: 'off' });
    expect(party.series?.bestOf).toBe(3);
  });

  it('refuses unknown values, non-hosts and games in progress, changing nothing', () => {
    const party = room('bob');
    for (const bad of ['bo7', 3, 'on', null, true]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { series: bad })).toThrow(SERIES_SETTING_ERROR);
    }
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', {})).toThrow(SETTINGS_EMPTY_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { series: 'bo3' })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    expect(party.series ?? null).toBeNull();
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    for (const p of party.players.values()) {
      gameEngine.randomizeLayout(party.roomCode, p.userId);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off' })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect(party.series?.bestOf).toBe(3);
  });

  it('everyone else hears the change', () => {
    const party = room('bob', 'cat');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the series to best of 5.', ['bob', 'cat']);
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off', turnSeconds: 60 });
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the turn limit to 60 seconds and the series to off.', ['bob', 'cat']);
    notices.mockReset();
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off' });
    expect(notices).not.toHaveBeenCalled();
  });

  it('is locked once a game of the series has counted, until the series is won', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['ann']);
    again(party);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' })).toThrow(SERIES_LOCKED_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off' })).toThrow(SERIES_LOCKED_ERROR);
    // The same value, or the other settings, still go through and keep the score.
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3', turnSeconds: 90 });
    expect(party.settings.turnSeconds).toBe(90);
    expect(score(party)).toEqual({ ann: 1, bob: 0 });
  });

  it('can change freely before the first game ends: a game stopped with End game does not count', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    for (const p of party.players.values()) {
      gameEngine.randomizeLayout(party.roomCode, p.userId);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    gameEngine.endGame(party.roomCode, 'ann');
    expect(party.series?.games).toBe(0);
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    expect(party.series?.bestOf).toBe(5);
  });

  it('the auto-start countdown starts again when the series changes', () => {
    const party = room('bob');
    for (const p of party.players.values()) {
      gameEngine.randomizeLayout(party.roomCode, p.userId);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.syncAutoStart(party);
    const first = gameEngine.autoStartAt(party.roomCode);
    expect(first).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    gameEngine.syncAutoStart(party);
    expect(gameEngine.autoStartAt(party.roomCode)).toBe(first! + 1_000);
  });
});

describe('series scoring', () => {
  it('best of 3: a point per win, and the first to 2 takes the series', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['ann']);
    expect(score(party)).toEqual({ ann: 1, bob: 0 });
    expect(gameEngine.toPublicState(party, 'bob').series).toMatchObject({ games: 1, championUserIds: [] });
    again(party);
    play(party, ['bob']);
    expect(score(party)).toEqual({ ann: 1, bob: 1 });
    expect(seriesEnded).not.toHaveBeenCalled();
    again(party);
    play(party, ['bob']);
    const series = gameEngine.toPublicState(party, 'ann').series!;
    expect(series.championUserIds).toEqual(['bob']);
    expect(series.games).toBe(3);
    // Points first: the champion heads the table.
    expect(series.scores.map((s) => [s.userId, s.points])).toEqual([['bob', 2], ['ann', 1]]);
  });

  it('best of 5 needs 3 wins', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    for (const winner of ['ann', 'ann', 'bob']) {
      play(party, [winner]);
      expect(party.series!.championUserIds).toEqual([]);
      again(party);
    }
    play(party, ['ann']);
    expect(party.series!.championUserIds).toEqual(['ann']);
    expect(score(party)).toEqual({ ann: 3, bob: 1 });
  });

  it('co-winners each get a point, and reaching the target on the same game makes co-champions', () => {
    const party = room('bob', 'cat');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['ann', 'bob']);
    expect(score(party)).toEqual({ ann: 1, bob: 1, cat: 0 });
    again(party);
    play(party, ['ann', 'bob']);
    expect([...party.series!.championUserIds].sort()).toEqual(['ann', 'bob']);
    expect(seriesEnded).toHaveBeenCalledTimes(1);
    expect([...seriesEnded.mock.calls[0][0].championUserIds].sort()).toEqual(['ann', 'bob']);
  });

  it('a win by default (everyone else quit) counts', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    for (const p of party.players.values()) {
      gameEngine.randomizeLayout(party.roomCode, p.userId);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    gameEngine.quitGame(party.roomCode, 'bob');
    expect(score(party)).toEqual({ ann: 1, bob: 0 });
    // Bob quit: still on the table, greyed out.
    expect(gameEngine.toPublicState(party, 'ann').series!.scores.find((s) => s.userId === 'bob')?.left).toBe(true);
  });

  it('players who leave keep their score, greyed out; new joiners start at 0', () => {
    const party = room('bob', 'cat');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    play(party, ['cat']);
    again(party);
    gameEngine.leaveParty(party.roomCode, 'cat');
    gameEngine.joinParty(party.roomCode, 'dan', 'Dan', 'player');
    const rows = gameEngine.toPublicState(party, 'ann').series!.scores;
    expect(rows).toEqual([
      { userId: 'cat', displayName: 'Cat', points: 1, left: true, guest: false, bot: false },
      { userId: 'ann', displayName: 'Ann', points: 0, left: false, guest: false, bot: false },
      { userId: 'bob', displayName: 'Bob', points: 0, left: false, guest: false, bot: false },
      { userId: 'dan', displayName: 'Dan', points: 0, left: false, guest: false, bot: false },
    ]);
    // Cat comes back: same row, no longer greyed out.
    gameEngine.joinParty(party.roomCode, 'cat', 'Cat', 'player');
    expect(gameEngine.toPublicState(party, 'ann').series!.scores.find((s) => s.userId === 'cat')).toMatchObject({ points: 1, left: false });
  });

  it('bots count like players', () => {
    const detach = gameEngine.setBotDriver({ assertCapacity: () => {}, attach: () => {}, isPlaying: () => true });
    try {
      const party = room();
      const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'normal');
      gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
      play(party, [botUserId]);
      again(party);
      play(party, [botUserId]);
      expect(party.series!.championUserIds).toEqual([botUserId]);
      const result = seriesEnded.mock.calls[0][0];
      expect(result.practice).toBe(true);
      expect(result.standings.find((s) => s.userId === botUserId)).toMatchObject({ bot: true, points: 2 });
    } finally {
      detach();
    }
  });

  it('a guest seat counts and is flagged', () => {
    const party = room();
    gameEngine.joinParty(party.roomCode, 'guest-abc', 'Gus', 'player', { guest: true });
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['guest-abc']);
    expect(gameEngine.toPublicState(party, 'ann').series!.scores[0]).toMatchObject({ userId: 'guest-abc', points: 1, guest: true });
  });
});

describe('series end: crown, hook and the next series', () => {
  it('tells onSeriesEnded listeners once, with the final table', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['ann']);
    again(party);
    play(party, ['ann']);
    expect(seriesEnded).toHaveBeenCalledTimes(1);
    expect(seriesEnded.mock.calls[0][0]).toEqual({
      roomCode: party.roomCode,
      bestOf: 3,
      games: 2,
      championUserIds: ['ann'],
      standings: [
        { userId: 'ann', displayName: 'Ann', points: 2, guest: false, bot: false },
        { userId: 'bob', displayName: 'Bob', points: 0, guest: false, bot: false },
      ],
      practice: false,
      endedAt: party.finishedAt,
    });
  });

  it('a listener that throws does not stop the game or the other listeners', () => {
    const party = room('bob');
    const boom = gameEngine.onSeriesEnded(() => {
      throw new Error('boom');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
      play(party, ['bob']);
      again(party);
      play(party, ['bob']);
      expect(party.status).toBe('finished');
      expect(seriesEnded).toHaveBeenCalledTimes(1);
    } finally {
      boom();
      error.mockRestore();
    }
  });

  it('the crown stays through Play again until the next game starts a fresh series of the same length', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['ann']);
    again(party);
    play(party, ['ann']);
    again(party);
    // Back in setup: still the final table and the crown, and new seats don't join a finished table.
    gameEngine.joinParty(party.roomCode, 'cat', 'Cat', 'player');
    const setup = gameEngine.toPublicState(party, 'bob').series!;
    expect(setup.championUserIds).toEqual(['ann']);
    expect(setup.scores.map((s) => s.userId)).toEqual(['ann', 'bob']);
    play(party, ['cat']);
    expect(gameEngine.toPublicState(party, 'bob').series).toMatchObject({ bestOf: 3, games: 1, championUserIds: [] });
    expect(score(party)).toEqual({ ann: 0, bob: 0, cat: 1 });
  });

  it('after a won series the host may switch length or turn it off', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['bob']);
    again(party);
    play(party, ['bob']);
    again(party);
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo5' });
    expect(gameEngine.toPublicState(party, 'ann').series).toMatchObject({ bestOf: 5, games: 0, championUserIds: [] });
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'off' });
    expect(gameEngine.toPublicState(party, 'ann').series).toBeNull();
  });

  it('picking the same length again after a won series keeps the crown (no change)', () => {
    const party = room('bob');
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    play(party, ['bob']);
    again(party);
    play(party, ['bob']);
    again(party);
    gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
    expect(party.series!.championUserIds).toEqual(['bob']);
  });

  it('a series off counts nothing and calls no hook', () => {
    const party = room('bob');
    play(party, ['ann']);
    again(party);
    play(party, ['ann']);
    expect(party.series ?? null).toBeNull();
    expect(seriesEnded).not.toHaveBeenCalled();
  });
});

describe('recordSeriesGame', () => {
  function seat(userId: string): PlayerState {
    return { userId, displayName: userId, guest: false, bot: null, quit: false } as PlayerState;
  }

  it('counts nothing once the series is won, or for a game with no winner', () => {
    const series: SeriesState = { bestOf: 3, games: 2, scores: [{ userId: 'a', displayName: 'a', points: 2, guest: false, bot: false }], championUserIds: ['a'] };
    expect(recordSeriesGame(series, [seat('a')], ['a'])).toBeNull();
    expect(series.games).toBe(2);
    const fresh: SeriesState = { bestOf: 3, games: 0, scores: [], championUserIds: [] };
    expect(recordSeriesGame(fresh, [seat('a')], [])).toBeNull();
    expect(fresh.games).toBe(0);
  });

  it('keeps the table to MAX_SERIES_SCORES rows, dropping the oldest 0-point leavers first', () => {
    const series: SeriesState = { bestOf: 5, games: 0, scores: [], championUserIds: [] };
    for (let i = 0; i < MAX_SERIES_SCORES + 10; i += 2) recordSeriesGame(series, [seat(`p${i}`), seat(`p${i + 1}`)], [`p${i}`]);
    // Nobody reaches 3, so every winner keeps a row; only 0-point leavers go.
    expect(series.scores.length).toBeLessThanOrEqual(MAX_SERIES_SCORES);
    expect(series.scores.filter((s) => s.points === 1)).toHaveLength((MAX_SERIES_SCORES + 10) / 2);
  });
});
