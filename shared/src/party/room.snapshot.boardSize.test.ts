import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from './party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';
import { PartyState } from '../types';

/** Board size in room snapshots: 6x6 rooms survive a restart; files without a size are 5x5. */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);

function party(size: 5 | 6, calls: number[]): PartyState {
  const p = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(p.roomCode, 'bob', 'Bob', 'player');
  if (size === 6) gameEngine.updateSettings(p.roomCode, 'ann', { boardSize: 6 });
  const board = size === 6 ? ID36 : ID25;
  gameEngine.setLayout(p.roomCode, 'ann', board);
  gameEngine.setLayout(p.roomCode, 'bob', [...board].reverse());
  for (const id of ['ann', 'bob']) gameEngine.setReady(p.roomCode, id);
  gameEngine.startGame(p.roomCode, 'ann');
  for (const n of calls) gameEngine.callNumber(p.roomCode, p.turnOrder[p.currentTurnIndex], n);
  return p;
}

/** A JSON round trip, the way the file goes to disk and back. */
function fileFor(p: PartyState): Record<string, unknown> {
  return JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt: 1_000, room: snapshotBody(p) }));
}

function room(file: Record<string, unknown>): Record<string, unknown> {
  return file['room'] as Record<string, unknown>;
}

function players(file: Record<string, unknown>): Record<string, unknown>[] {
  return room(file)['players'] as Record<string, unknown>[];
}

function errorOf(file: unknown): string {
  const parsed = parseRoomSnapshot(file, undefined, 2_000);
  return parsed.ok ? 'ok' : parsed.error;
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
  vi.useRealTimers();
});

describe('room snapshot: board size', () => {
  it('a 5x5 room writes no size, exactly as before', () => {
    const body = snapshotBody(party(5, [1, 2]));
    expect(body.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
  });

  it('round-trips a 6x6 game in progress', () => {
    const p = party(6, [36, 1, 30]);
    const file = fileFor(p);
    expect((room(file)['settings'] as Record<string, unknown>)['boardSize']).toBe(6);
    const parsed = parseRoomSnapshot(file, p.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.settings.boardSize).toBe(6);
    expect(parsed.party.players.get('ann')!.layout).toEqual(ID36);
    expect(parsed.party.calledNumbers).toEqual([36, 1, 30]);
  });

  it('keeps line counts above 12 on a 6x6 board', () => {
    const file = fileFor(party(6, [1]));
    players(file)[0]['linesCompleted'] = 13;
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok && parsed.party.players.get('ann')!.linesCompleted).toBe(13);
  });

  it('reads an older file with no size as 5x5', () => {
    const file = fileFor(party(5, [1]));
    delete (room(file)['settings'] as Record<string, unknown>)['boardSize'];
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.party.settings.boardSize).toBeUndefined();
  });

  it('a stored size of 5 reads as a 5x5 room with the size left out', () => {
    const file = fileFor(party(5, [1]));
    (room(file)['settings'] as Record<string, unknown>)['boardSize'] = 5;
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok && 'boardSize' in parsed.party.settings).toBe(false);
  });

  it('refuses an unknown size', () => {
    const file = fileFor(party(6, [1]));
    (room(file)['settings'] as Record<string, unknown>)['boardSize'] = 7;
    expect(errorOf(file)).toBe('settings.boardSize is unknown');
  });

  it('refuses boards that do not fit the room', () => {
    const six = fileFor(party(6, [1]));
    players(six)[1]['layout'] = ID25;
    expect(errorOf(six)).toBe('players[1].layout must have 36 cells');
    partyStore.clear();
    const five = fileFor(party(5, [1]));
    players(five)[0]['layout'] = ID36;
    expect(errorOf(five)).toBe('players[0].layout must have 25 cells');
  });

  it('refuses numbers past the board, on a board or in the calls', () => {
    const five = fileFor(party(5, [1]));
    players(five)[0]['layout'] = [...ID25.slice(0, 24), 26];
    expect(errorOf(five)).toBe('players[0].layout has a cell outside 1-25');
    partyStore.clear();
    const six = fileFor(party(6, [1]));
    room(six)['calledNumbers'] = [37];
    expect(errorOf(six)).toBe('calledNumbers is invalid');
  });
});
