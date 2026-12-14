import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from './party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';
import { PartyState } from '../types';

/** Blind mode in room snapshots: a Blind game survives a restart still blind; files without the flag are off. */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);

function party(blind: boolean, calls: number[]): PartyState {
  const p = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(p.roomCode, 'bob', 'Bob', 'player');
  if (blind) gameEngine.updateSettings(p.roomCode, 'ann', { blind: true });
  gameEngine.setLayout(p.roomCode, 'ann', ID25);
  gameEngine.setLayout(p.roomCode, 'bob', [...ID25].reverse());
  for (const id of ['ann', 'bob']) gameEngine.setReady(p.roomCode, id);
  gameEngine.startGame(p.roomCode, 'ann');
  for (const n of calls) gameEngine.callNumber(p.roomCode, p.turnOrder[p.currentTurnIndex], n);
  return p;
}

function fileFor(p: PartyState): Record<string, unknown> {
  return JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt: 1_000, room: snapshotBody(p) }));
}

function settingsOf(file: Record<string, unknown>): Record<string, unknown> {
  return (file['room'] as Record<string, unknown>)['settings'] as Record<string, unknown>;
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
  vi.useRealTimers();
});

describe('room snapshot: Blind mode', () => {
  it('a normal room writes no flag, exactly as before', () => {
    expect(snapshotBody(party(false, [1])).settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
  });

  it('round-trips a Blind game in progress, still hiding the other count', () => {
    const p = party(true, [1, 2, 3, 4, 5, 6]);
    const file = fileFor(p);
    expect(settingsOf(file)['blind']).toBe(true);
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, p.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.settings.blind).toBe(true);
    const bobSees = gameEngine.toPublicState(parsed.party, 'bob').players.map((p) => p.linesCompleted);
    expect(bobSees[0]).toBeNull();
    expect(bobSees[1]).toBe(parsed.party.players.get('bob')!.linesCompleted);
  });

  it('reads an older file with no flag as off', () => {
    const file = fileFor(party(true, [1]));
    delete settingsOf(file)['blind'];
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok && 'blind' in parsed.party.settings).toBe(false);
  });

  it('a stored false reads as off with the flag left out', () => {
    const file = fileFor(party(false, [1]));
    settingsOf(file)['blind'] = false;
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok && 'blind' in parsed.party.settings).toBe(false);
  });

  it('refuses anything but a boolean', () => {
    for (const bad of ['on', 1, null]) {
      partyStore.clear();
      const file = fileFor(party(true, [1]));
      settingsOf(file)['blind'] = bad;
      const parsed = parseRoomSnapshot(file, undefined, 2_000);
      expect(parsed.ok ? 'ok' : parsed.error).toBe('settings.blind is unknown');
    }
  });
});
