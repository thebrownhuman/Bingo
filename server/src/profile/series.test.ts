import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordSeriesWin: vi.fn(() => ['series-champ']), recordGame: vi.fn(), recordPractice: vi.fn() },
}));

import { userStore } from '../db/userStore';
import { onBadgesEarned } from './game.result';
import { SeriesEndedInfo, wireSeriesWins } from './series';

/** Stands in for the engine's `onSeriesEnded` until the series feature is on main. */
function stubEngine() {
  const listeners: ((info: SeriesEndedInfo) => void)[] = [];
  return {
    onSeriesEnded: (l: (info: SeriesEndedInfo) => void) => {
      listeners.push(l);
      return () => listeners.splice(listeners.indexOf(l), 1);
    },
    end: (info: SeriesEndedInfo) => listeners.forEach((l) => l(info)),
    count: () => listeners.length,
  };
}

beforeEach(() => vi.clearAllMocks());

describe('series wins', () => {
  it('counts a won series for each account champion and announces the badge', () => {
    const engine = stubEngine();
    const stop = wireSeriesWins(engine);
    const heard: unknown[] = [];
    const quiet = onBadgesEarned((...a) => heard.push(a));
    engine.end({ roomCode: 'ROOM', champions: [{ userId: 'ava' }, { userId: 'guest-1', guest: true }], standings: [{ userId: 'me' }] });
    quiet();
    expect(userStore.recordSeriesWin).toHaveBeenCalledTimes(1);
    expect(userStore.recordSeriesWin).toHaveBeenCalledWith('ava');
    expect(heard).toEqual([['ava', 'ROOM', ['series-champ']]]);
    stop();
    expect(engine.count()).toBe(0);
  });

  it('ignores a series with a bot seated', () => {
    const engine = stubEngine();
    wireSeriesWins(engine);
    engine.end({ roomCode: 'ROOM', champions: [{ userId: 'me' }], standings: [{ userId: 'bot-1', bot: true }] });
    expect(userStore.recordSeriesWin).not.toHaveBeenCalled();
  });

  it('does nothing on an engine without series events', () => {
    expect(() => wireSeriesWins({})()).not.toThrow();
  });
});
