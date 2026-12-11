import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

// The engine with the real player store (not a mock): a game that ends while
// the disk refuses the save still finishes for everyone, the result stays in
// memory, the failure is logged, and the next save writes it out.

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

let dir: string;
let engine: typeof import('./game.engine');
let store: typeof import('../db/userStore');
let parties: typeof import('../party/party.store');

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-engine-save-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  store = await import('../db/userStore');
  parties = await import('../party/party.store');
  engine = await import('./game.engine');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(async () => {
  const { gameEngine } = engine;
  for (const party of parties.partyStore.all()) {
    gameEngine.clearTurnTimer(party.roomCode);
    gameEngine.clearAbandonTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    parties.partyStore.remove(party.roomCode);
  }
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await store.userStore.flush();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const user = (name: string): User => ({ id: `id-${name}`, username: name, passwordHash: 'h', displayName: name.toUpperCase(), role: 'player', tokenVersion: 0, mustChangePassword: false, games: [] });
const onDisk = (name: string): User => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf-8'));

/** Two players, identical cards: both finish five lines on the same call. */
function playToTheEnd() {
  const { gameEngine } = engine;
  const party = gameEngine.createParty('id-ann', 'ANN', 'admin');
  gameEngine.joinParty(party.roomCode, 'id-ben', 'BEN', 'player');
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, 'id-ann');
  for (let n = 1; party.status === 'in_progress' && n <= 25; n++) {
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  }
  return party;
}

describe('game end while the disk refuses the save', () => {
  it('finishes the game, logs the failure, keeps the result in memory, and saves it next time', async () => {
    const { userStore } = store;
    await userStore.upsert(user('ann'));
    await userStore.upsert(user('ben'));
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const party = playToTheEnd();

    // The game result does not wait on, or depend on, the disk.
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['id-ann', 'id-ben']);
    await userStore.flush();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('could not save ann'), expect.any(Error));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('could not save ben'), expect.any(Error));
    expect(userStore.writeStats().failed).toBe(2);
    expect(userStore.byId('id-ann')!.games).toHaveLength(1);
    expect(onDisk('ann').games).toHaveLength(0);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // The disk recovers: the next game's save carries both results.
    rename.mockRestore();
    expect(playToTheEnd().status).toBe('finished');
    await userStore.flush();
    expect(onDisk('ann').games).toHaveLength(2);
    expect(onDisk('ben').gamesPlayed).toBe(2);
  });
});
