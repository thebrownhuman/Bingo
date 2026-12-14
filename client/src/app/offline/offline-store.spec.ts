import { gameEngine, partyStore, PartyState } from '@bingo/shared';
import {
  appendHistory,
  clearRoom,
  loadHistory,
  loadOfflinePlayer,
  loadRoom,
  OFFLINE_HISTORY_KEY,
  OFFLINE_HISTORY_MAX,
  OFFLINE_PLAYER_KEY,
  OFFLINE_ROOM_KEY,
  OfflineGameRecord,
  recordOf,
  saveOfflineName,
  saveRoom,
} from './offline-store';

/** localStorage stand-in; `full` makes every write throw, as a full or private-mode store does. */
class MemoryStore {
  readonly data = new Map<string, string>();
  full = false;
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.full) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function record(roomCode: string, finishedAt: number): OfflineGameRecord {
  return { offline: true, roomCode, finishedAt, you: 'local-a', players: [], winnerUserIds: [], calls: 5 };
}

describe('offline store', () => {
  let store: MemoryStore;
  beforeEach(() => (store = new MemoryStore()));
  afterEach(() => {
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    gameEngine.stopAllTimers();
  });

  describe('player', () => {
    it('makes a local- id once and keeps it', () => {
      const first = loadOfflinePlayer(store, () => 'abc');
      expect(first).toEqual({ id: 'local-abc', name: null });
      expect(loadOfflinePlayer(store, () => 'other').id).toBe('local-abc');
    });

    it('keeps the name last played under', () => {
      loadOfflinePlayer(store, () => 'abc');
      saveOfflineName(store, 'Ava');
      expect(loadOfflinePlayer(store)).toEqual({ id: 'local-abc', name: 'Ava' });
    });

    it('replaces a saved id that is not a local seat (an account or guest id)', () => {
      store.setItem(OFFLINE_PLAYER_KEY, JSON.stringify({ id: 'guest-1', name: 'X' }));
      expect(loadOfflinePlayer(store, () => 'n').id).toBe('local-n');
    });
  });

  describe('room snapshot', () => {
    function party(): PartyState {
      return gameEngine.createParty('local-host', 'Ava', 'player', 4);
    }

    it('saves and restores the room through the snapshot parser', () => {
      const p = party();
      expect(saveRoom(store, p)).toBeTrue();
      const back = loadRoom(store);
      expect(back?.roomCode).toBe(p.roomCode);
      expect(back?.players.get('local-host')?.displayName).toBe('Ava');
    });

    it('drops a file the parser refuses', () => {
      store.setItem(OFFLINE_ROOM_KEY, JSON.stringify({ version: 99 }));
      expect(loadRoom(store)).toBeNull();
      expect(store.getItem(OFFLINE_ROOM_KEY)).toBeNull();
    });

    it('drops a file that is not JSON', () => {
      store.setItem(OFFLINE_ROOM_KEY, '{nope');
      expect(loadRoom(store)).toBeNull();
    });

    it('reports a refused write and keeps going', () => {
      store.full = true;
      expect(saveRoom(store, party())).toBeFalse();
    });

    it('clears the room', () => {
      saveRoom(store, party());
      clearRoom(store);
      expect(loadRoom(store)).toBeNull();
    });
  });

  describe('history', () => {
    it('records a finished party from your seat', () => {
      const p = gameEngine.createParty('local-host', 'Ava', 'player', 4);
      expect(recordOf(p, 'local-host')).toBeNull();
      p.status = 'finished';
      p.finishedAt = 1234;
      p.winnerUserIds = ['local-host'];
      p.calledNumbers = [1, 2, 3];
      expect(recordOf(p, 'local-host')).toEqual({
        offline: true,
        roomCode: p.roomCode,
        finishedAt: 1234,
        you: 'local-host',
        players: [{ userId: 'local-host', displayName: 'Ava', bot: null }],
        winnerUserIds: ['local-host'],
        calls: 3,
      });
    });

    it('lists newest first, once per game, at most 50', () => {
      expect(appendHistory(store, record('AAAA', 1))).toBeTrue();
      expect(appendHistory(store, record('AAAA', 1))).toBeFalse();
      appendHistory(store, record('BBBB', 2));
      expect(loadHistory(store).map((r) => r.roomCode)).toEqual(['BBBB', 'AAAA']);
      for (let i = 0; i < OFFLINE_HISTORY_MAX + 5; i++) appendHistory(store, record('CCCC', 100 + i));
      const list = loadHistory(store);
      expect(list.length).toBe(OFFLINE_HISTORY_MAX);
      expect(list[0].finishedAt).toBe(100 + OFFLINE_HISTORY_MAX + 4);
    });

    it('skips entries that are not offline game records', () => {
      store.setItem(OFFLINE_HISTORY_KEY, JSON.stringify([record('AAAA', 1), { roomCode: 'X' }, 'junk']));
      expect(loadHistory(store).map((r) => r.roomCode)).toEqual(['AAAA']);
    });
  });
});
