import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from './party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';
import { PartyState } from '../types';

/** Speed in room snapshots: a Speed room survives a restart; files without it are an ordinary room. */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);

function party(speed: boolean): PartyState {
  const p = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(p.roomCode, 'bob', 'Bob', 'player');
  gameEngine.updateSettings(p.roomCode, 'ann', { turnSeconds: 60 });
  if (speed) gameEngine.updateSettings(p.roomCode, 'ann', { speed: true });
  gameEngine.setLayout(p.roomCode, 'ann', ID25);
  gameEngine.setLayout(p.roomCode, 'bob', [...ID25].reverse());
  for (const id of ['ann', 'bob']) gameEngine.setReady(p.roomCode, id);
  gameEngine.startGame(p.roomCode, 'ann');
  gameEngine.callNumber(p.roomCode, p.turnOrder[p.currentTurnIndex], 5);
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

describe('room snapshot: Speed', () => {
  it('an ordinary room writes no speed key, exactly as before', () => {
    expect(snapshotBody(party(false)).settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off' });
  });

  it('round-trips a Speed game, keeping the host\'s own turn limit', () => {
    const p = party(true);
    const file = fileFor(p);
    expect(settingsOf(file)).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off', speed: true });
    const parsed = parseRoomSnapshot(file, p.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off', speed: true });
  });

  it('reads an older file with no speed key as an ordinary room', () => {
    const file = fileFor(party(false));
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect('speed' in parsed.party.settings).toBe(false);
  });

  it('a stored speed:false reads as off with the key left out', () => {
    const file = fileFor(party(false));
    settingsOf(file)['speed'] = false;
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok && 'speed' in parsed.party.settings).toBe(false);
  });

  it('refuses an unknown speed value', () => {
    const file = fileFor(party(true));
    settingsOf(file)['speed'] = 'fast';
    const parsed = parseRoomSnapshot(file, undefined, 2_000);
    expect(parsed.ok ? 'ok' : parsed.error).toBe('settings.speed is unknown');
  });

  it('a restored Speed room still turns Speed off to the earlier values', () => {
    const p = party(true);
    const parsed = parseRoomSnapshot(fileFor(p), p.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.settings.turnSeconds).toBe(60);
  });
});
