import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { gameEngine } from '../game/game.engine';
import { partyStore } from './party.store';
import { RoomPersistence } from './room.persistence';
import { ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';
import { PartyState } from '../types';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const quietLog = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });

let dir: string;
let now: number;

function persistence(options: Partial<ConstructorParameters<typeof RoomPersistence>[0]> = {}) {
  return new RoomPersistence({ dir, rooms: () => partyStore.all(), log: quietLog(), now: () => now, ...options });
}

function lobby(host = 'ann', guest = 'bob'): PartyState {
  const party = gameEngine.createParty(host, host.toUpperCase(), 'player');
  gameEngine.joinParty(party.roomCode, guest, guest.toUpperCase(), 'player');
  return party;
}

function readSnapshot(code: string): { version: number; savedAt: number; room: ReturnType<typeof snapshotBody> } {
  return JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf-8'));
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'bingo-rooms-'));
  now = 1_700_000_000_000;
});

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('RoomPersistence: writing', () => {
  it('writes one file per room and nothing else (no temp files left behind)', async () => {
    const a = lobby('ann', 'bob');
    const b = lobby('cat', 'dan');
    await persistence().flush();
    expect(readdirSync(dir).sort()).toEqual([`${a.roomCode}.json`, `${b.roomCode}.json`].sort());
    const file = readSnapshot(a.roomCode);
    expect(file.version).toBe(ROOM_SNAPSHOT_VERSION);
    expect(file.savedAt).toBe(now);
    expect(file.room).toEqual(snapshotBody(a));
  });

  it('coalesces: an unchanged room is not rewritten, a changed one is written once per flush', async () => {
    const party = lobby();
    const store = persistence();
    const writes = vi.spyOn(fsp, 'writeFile');
    await store.flush();
    expect(writes).toHaveBeenCalledTimes(1);

    await store.flush();
    expect(writes).toHaveBeenCalledTimes(1);

    // Many changes between two flushes: still one write, with the latest state.
    gameEngine.setLayout(party.roomCode, 'bob', IDENTITY);
    gameEngine.setReady(party.roomCode, 'bob');
    gameEngine.unsetReady(party.roomCode, 'bob');
    gameEngine.setReady(party.roomCode, 'bob');
    await store.flush();
    expect(writes).toHaveBeenCalledTimes(2);
    expect(readSnapshot(party.roomCode).room.players[1].ready).toBe(true);

    // A heartbeat changes presence only, which isn't saved.
    gameEngine.heartbeat(party.roomCode, 'bob');
    await store.flush();
    expect(writes).toHaveBeenCalledTimes(2);
  });

  it('rewrites an idle room with someone connected every keepalive period, so savedAt keeps up', async () => {
    const party = lobby();
    const store = persistence({ keepaliveRewriteMs: 60_000 });
    await store.flush();
    now += 59_000;
    await store.flush();
    expect(readSnapshot(party.roomCode).savedAt).toBe(now - 59_000);
    now += 1_000;
    await store.flush();
    expect(readSnapshot(party.roomCode).savedAt).toBe(now);
  });

  it('runs flushes one at a time, so the newest state always ends up on disk', async () => {
    const party = lobby();
    const store = persistence();
    gameEngine.setLayout(party.roomCode, 'bob', IDENTITY);
    const first = store.flush();
    gameEngine.setReady(party.roomCode, 'bob');
    const second = store.flush();
    await Promise.all([first, second]);
    expect(readSnapshot(party.roomCode).room.players[1].ready).toBe(true);
  });

  it('deletes the file when the room closes', async () => {
    const party = lobby();
    const store = persistence();
    await store.flush();
    gameEngine.leaveParty(party.roomCode, 'bob');
    gameEngine.leaveParty(party.roomCode, 'ann');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    await store.flush();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('close writes a final snapshot of every room with a fresh savedAt, then stops writing', async () => {
    const party = lobby();
    const store = persistence();
    await store.flush();
    now += 5_000;
    await store.close();
    expect(readSnapshot(party.roomCode).savedAt).toBe(now);
    gameEngine.setLayout(party.roomCode, 'bob', IDENTITY);
    await store.flush();
    expect(readSnapshot(party.roomCode).room.players[1].layout).not.toEqual(IDENTITY);
  });

  it('keeps going when a write fails, logs it once, and retries on the next flush', async () => {
    const party = lobby();
    const log = quietLog();
    const store = persistence({ log });
    const rename = vi.spyOn(fsp, 'rename').mockRejectedValue(new Error('disk full'));
    await store.flush();
    await store.flush();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]); // the temp file was cleaned up
    rename.mockRestore();
    await store.flush();
    expect(readSnapshot(party.roomCode).room.roomCode).toBe(party.roomCode);
  });
});

describe('RoomPersistence: loading', () => {
  async function saveAndForget(): Promise<string> {
    const party = lobby();
    await persistence().flush();
    gameEngine.stopAllTimers();
    partyStore.clear();
    return party.roomCode;
  }

  it('loads valid snapshots and removes stale temp files', async () => {
    const code = await saveAndForget();
    writeFileSync(path.join(dir, `${code}.json.123.4.tmp`), '{"half": ');
    const report = await persistence().load();
    expect(report.rooms.map((r) => r.party.roomCode)).toEqual([code]);
    expect(report.invalid).toEqual([]);
    expect(readdirSync(dir)).toEqual([`${code}.json`]);
  });

  it('skips a corrupt or invalid file, logs it and sets it aside as .bad', async () => {
    const code = await saveAndForget();
    writeFileSync(path.join(dir, 'ABCD.json'), '{ not json');
    writeFileSync(path.join(dir, 'WXYZ.json'), JSON.stringify({ version: 1, savedAt: now, room: { roomCode: 'WXYZ' } }));
    writeFileSync(path.join(dir, 'oops.json'), '{}');
    const log = quietLog();
    const report = await persistence({ log }).load();
    expect(report.rooms.map((r) => r.party.roomCode)).toEqual([code]);
    expect(report.invalid.sort()).toEqual(['ABCD.json', 'WXYZ.json', 'oops.json']);
    expect(log.warn).toHaveBeenCalledTimes(3);
    expect(readdirSync(dir).sort()).toEqual(['ABCD.json.bad', 'WXYZ.json.bad', `${code}.json`, 'oops.json.bad'].sort());
  });

  it('drops and deletes a snapshot older than the max age', async () => {
    const code = await saveAndForget();
    now += 2 * 60 * 60_000 + 1;
    const report = await persistence().load();
    expect(report.rooms).toEqual([]);
    expect(report.expired).toEqual([code]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps a snapshot just inside the max age', async () => {
    await saveAndForget();
    now += 2 * 60 * 60_000;
    expect((await persistence().load()).rooms).toHaveLength(1);
  });

  it('creates the directory when it does not exist yet', async () => {
    rmSync(dir, { recursive: true, force: true });
    const report = await persistence().load();
    expect(report.rooms).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('after adopt, an unchanged restored room is not rewritten, and a discarded one is deleted', async () => {
    const code = await saveAndForget();
    const store = persistence();
    const [{ party, savedAt }] = (await store.load()).rooms;
    gameEngine.restoreParty(party);
    store.adopt(party, savedAt);
    const writes = vi.spyOn(fsp, 'writeFile');
    await store.flush();
    expect(writes).not.toHaveBeenCalled();
    await store.discard(code);
    expect(readdirSync(dir)).toEqual([]);
  });
});
