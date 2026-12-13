import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeriesResult } from '../party/series';
import type { PartyState } from '../types';

/** A won best of 3, as the engine reports it. */
function result(over: Partial<SeriesResult> = {}): SeriesResult {
  return {
    roomCode: 'ROOM',
    bestOf: 3,
    games: 2,
    championUserIds: ['ava'],
    standings: [
      { userId: 'ava', displayName: 'Ava', points: 2, guest: false, bot: false },
      { userId: 'ben', displayName: 'Ben', points: 0, guest: false, bot: false },
      { userId: 'guest-1', displayName: 'Visitor', points: 0, guest: true, bot: false },
    ],
    practice: false,
    endedAt: 1_000,
    ...over,
  };
}

describe('series records (store mocked)', () => {
  const recordSeries = vi.fn((_id: string, _opponents: readonly string[], champions: readonly string[]) =>
    champions.includes(_id) ? ['series-champ'] : []
  );

  beforeEach(() => {
    vi.resetModules();
    recordSeries.mockClear();
    vi.doMock('../db/userStore', () => ({ userStore: { recordSeries, recordGame: vi.fn(), recordPractice: vi.fn() } }));
  });
  afterEach(() => vi.doUnmock('../db/userStore'));

  it('gives every account at the table the series, and announces the champion badge', async () => {
    const { wireSeriesWins } = await import('./series');
    const { onBadgesEarned } = await import('./game.result');
    const listeners: ((r: SeriesResult) => void)[] = [];
    const engine = {
      onSeriesEnded: (l: (r: SeriesResult) => void) => {
        listeners.push(l);
        return () => void listeners.splice(listeners.indexOf(l), 1);
      },
    };
    const stop = wireSeriesWins(engine);
    const heard: unknown[] = [];
    const quiet = onBadgesEarned((...a) => heard.push(a));
    listeners.forEach((l) => l(result()));
    quiet();
    // The guest has no account; the two accounts each get the series once.
    expect(recordSeries.mock.calls).toEqual([
      ['ava', ['ava', 'ben'], ['ava'], 1_000],
      ['ben', ['ava', 'ben'], ['ava'], 1_000],
    ]);
    expect(heard).toEqual([['ava', 'ROOM', ['series-champ']]]);
    stop();
    expect(listeners).toHaveLength(0);
  });

  it('counts nothing for a series with a bot in it', async () => {
    const { handleSeriesEnded } = await import('./series');
    handleSeriesEnded(result({ practice: true }));
    handleSeriesEnded(
      result({ standings: [...result().standings, { userId: 'bot-1', displayName: 'Bot 1', points: 1, guest: false, bot: true }] })
    );
    expect(recordSeries).not.toHaveBeenCalled();
  });
});

/** Calling 1..21 in order gives this board 5 lines on call 21. */
const WINS = Array.from({ length: 25 }, (_, i) => i + 1);
/** Four diagonal blockers: calling 1..21 never wins it. */
const LOSES = (() => {
  const blockers = new Map([[0, 22], [6, 23], [18, 24], [24, 25]]);
  let next = 1;
  return Array.from({ length: 25 }, (_, i) => blockers.get(i) ?? next++);
})();

describe('a finished series, through the real engine and player store', () => {
  const previous = process.env.BINGO_PLAYERS_DIR;
  afterEach(() => {
    vi.useRealTimers();
    if (previous === undefined) delete process.env.BINGO_PLAYERS_DIR;
    else process.env.BINGO_PLAYERS_DIR = previous;
  });

  it('updates the Series champion badge and the series head-to-head on both profiles', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-series-'));
    process.env.BINGO_PLAYERS_DIR = dir;
    for (const [id, name] of [['ann', 'Ann'], ['bob', 'Bob']]) {
      fs.writeFileSync(
        path.join(dir, `${id}.json`),
        JSON.stringify({ id, username: id, passwordHash: 'h', displayName: name, role: 'player', tokenVersion: 0, games: [] })
      );
    }
    vi.resetModules();
    vi.useFakeTimers();
    const { gameEngine } = await import('../game/game.engine');
    const { partyStore } = await import('../party/party.store');
    const { userStore } = await import('../db/userStore');
    const { wireSeriesWins } = await import('./series');
    const { onBadgesEarned } = await import('./game.result');
    const { buildProfile } = await import('./profile.routes');
    for (const hook of ['onNotice', 'onStateChange', 'onPartyClosed', 'onPlayerRemoved'] as const) gameEngine[hook](() => {});
    const stop = wireSeriesWins(gameEngine);
    const badges: unknown[] = [];
    const quiet = onBadgesEarned((userId, _room, ids) => badges.push([userId, ids]));

    try {
      const party = gameEngine.createParty('ann', 'Ann', 'player');
      gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
      gameEngine.updateSettings(party.roomCode, 'ann', { series: 'bo3' });
      const play = (p: PartyState, winner: string) => {
        for (const seat of p.players.values()) {
          gameEngine.setLayout(p.roomCode, seat.userId, seat.userId === winner ? WINS : LOSES);
          gameEngine.setReady(p.roomCode, seat.userId);
        }
        gameEngine.startGame(p.roomCode, p.adminUserId);
        for (let n = 1; p.status === 'in_progress'; n++) gameEngine.callNumber(p.roomCode, p.turnOrder[p.currentTurnIndex], n);
      };
      play(party, 'ann');
      expect(userStore.byId('ann')!.totals!.seriesWins).toBe(0);
      gameEngine.restartGame(party.roomCode, party.adminUserId);
      play(party, 'ann');

      const ann = userStore.byId('ann')!;
      const bob = userStore.byId('bob')!;
      expect(ann.totals!.seriesWins).toBe(1);
      expect(bob.totals!.seriesWins).toBe(0);
      expect(ann.badges).toHaveProperty('series-champ');
      expect(bob.badges ?? {}).not.toHaveProperty('series-champ');
      expect(badges).toContainEqual(['ann', ['series-champ']]);
      expect(ann.totals!.seriesH2h).toEqual({ bob: [1, 0, 1] });
      expect(bob.totals!.seriesH2h).toEqual({ ann: [0, 1, 1] });
      // Games head-to-head keeps counting games, apart from series.
      expect(ann.totals!.h2h.bob).toEqual([2, 0, 2]);

      // On the profile: Bob looking at Ann sees her lead the series 1-0.
      const annAsBobSees = buildProfile(ann, 'bob');
      expect(annAsBobSees.seriesVersus).toEqual({ wins: 0, losses: 1, series: 1 });
      expect(annAsBobSees.badges.find((b) => b.id === 'series-champ')!.earnedAt).not.toBeNull();
      expect(buildProfile(ann, 'ann').seriesVersus).toBeNull();
    } finally {
      quiet();
      stop();
      for (const p of partyStore.all()) gameEngine.closeParty(p);
      await userStore.flush();
    }
  });
});
