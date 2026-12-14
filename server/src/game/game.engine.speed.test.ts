import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { AWAY_TURN_DELAY_MS, DEFAULT_TIMING, TURN_GRACE_MS, TURN_TIMEOUT_MS, configureTiming, gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import {
  SETTINGS_HOST_ONLY_ERROR,
  SETTINGS_SETUP_ONLY_ERROR,
  SPEED_ERROR,
  SPEED_LOCKED_ERROR,
  botSpeedOf,
  describeSettingsChange,
  isSpeed,
  turnSecondsOf,
  turnTimeoutFor,
} from '../party/room.settings';
import { DEFAULT_ROOM_SETTINGS, PartyState, SPEED_TURN_SECONDS, TURN_SECONDS_OPTIONS } from '../types';

/** Speed mode: 10 s turns and fast bots, switched by the host in setup, the host's own values kept for when it goes off. */

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const ID25 = range(25);
const ID36 = range(36);

const notices = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  notices.mockReset();
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

function room(): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
  return party;
}

function start(party: PartyState, size: 5 | 6 = 5): void {
  const board = size === 6 ? ID36 : ID25;
  gameEngine.setLayout(party.roomCode, 'ann', board);
  gameEngine.setLayout(party.roomCode, 'bob', [...board].reverse());
  for (const id of ['ann', 'bob']) gameEngine.setReady(party.roomCode, id);
  gameEngine.startGame(party.roomCode, 'ann');
}

function currentTurn(party: PartyState): string {
  return party.turnOrder[party.currentTurnIndex];
}

describe('speed mode: the setting', () => {
  it('a new room has Speed off and its settings leave the key out', () => {
    const party = room();
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect('speed' in party.settings).toBe(false);
    expect('speed' in gameEngine.toPublicState(party, 'bob').settings).toBe(false);
  });

  it('the host turns it on, everyone hears it, public state carries it', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    expect(party.settings.speed).toBe(true);
    expect(gameEngine.toPublicState(party, 'bob').settings.speed).toBe(true);
    expect(notices).toHaveBeenCalledWith(party.roomCode, 'Ann turned Speed on.', ['bob']);
  });

  it('turning it off leaves the key out again and says so', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: false });
    expect('speed' in party.settings).toBe(false);
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann turned Speed off.', ['bob']);
  });

  it('speed:false on an ordinary room changes nothing and says nothing', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: false });
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(notices).not.toHaveBeenCalled();
  });

  it('refuses anything but a boolean', () => {
    const party = room();
    for (const bad of ['on', 1, 0, null, {}]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { speed: bad })).toThrow(SPEED_ERROR);
    }
    expect('speed' in party.settings).toBe(false);
  });

  it('only the host, only in setup', () => {
    const party = room();
    expect(() => gameEngine.updateSettings(party.roomCode, 'bob', { speed: true })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    start(party);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { speed: true })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect('speed' in party.settings).toBe(false);
  });

  it('is refused in a daily room', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    party.daily = { day: '2026-01-01', number: 1, ranked: true, seed: 1, playerId: 'ann', bots: [] } as unknown as PartyState['daily'];
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { speed: true })).toThrow();
    expect('speed' in party.settings).toBe(false);
  });

  it('describes a change on its own and alongside others', () => {
    const off = { ...DEFAULT_ROOM_SETTINGS };
    const on = { ...DEFAULT_ROOM_SETTINGS, speed: true as const };
    expect(describeSettingsChange('Ann', off, on)).toBe('Ann turned Speed on.');
    expect(describeSettingsChange('Ann', on, off)).toBe('Ann turned Speed off.');
    expect(describeSettingsChange('Ann', off, { ...on, boardSize: 6 })).toBe('Ann set the board to 6x6 and turned Speed on.');
    expect(describeSettingsChange('Ann', on, on)).toBeNull();
  });

  it('keeps Speed through other changes, and 6x6 through Speed', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true, boardSize: 6, hints: 'three' });
    gameEngine.updateSettings(party.roomCode, 'ann', { hints: 'unlimited' });
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'unlimited', boardSize: 6, speed: true });
  });
});

describe('speed mode: the turn limit and bot speed are locked', () => {
  it('refuses a turn limit or bot speed while Speed is on', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 })).toThrow(SPEED_LOCKED_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed: 'relaxed' })).toThrow(SPEED_LOCKED_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { speed: true, turnSeconds: 15 })).toThrow(SPEED_LOCKED_ERROR);
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off', speed: true });
  });

  it('turning Speed on with a turn limit in the same patch is refused too, and changes nothing', () => {
    const party = room();
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { speed: true, botSpeed: 'relaxed' })).toThrow(SPEED_LOCKED_ERROR);
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
  });

  it('turning Speed off and picking a turn limit in one patch works', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: false, turnSeconds: 60 });
    expect(party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off' });
  });

  it('the effective values are 10 s and fast; the host\'s own are untouched', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60, botSpeed: 'relaxed' });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    expect(party.settings.turnSeconds).toBe(60);
    expect(party.settings.botSpeed).toBe('relaxed');
    expect(isSpeed(party.settings)).toBe(true);
    expect(turnSecondsOf(party.settings)).toBe(SPEED_TURN_SECONDS);
    expect(botSpeedOf(party.settings)).toBe('fast');
  });

  it('turning Speed off brings back the earlier turn limit and bot speed', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 90, botSpeed: 'relaxed', hints: 'three' });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: false });
    expect(party.settings).toEqual({ turnSeconds: 90, botSpeed: 'relaxed', hints: 'three' });
    expect(turnSecondsOf(party.settings)).toBe(90);
    expect(botSpeedOf(party.settings)).toBe('relaxed');
  });

  it('10 is not a picker option', () => {
    expect(TURN_SECONDS_OPTIONS).toEqual([15, 30, 60, 90]);
    const party = room();
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 10 })).toThrow();
  });

  it('a speed turn window scales from the base timeout', () => {
    expect(turnTimeoutFor({ ...DEFAULT_ROOM_SETTINGS, speed: true }, 30_000)).toBe(10_000);
    expect(turnTimeoutFor({ ...DEFAULT_ROOM_SETTINGS, turnSeconds: 90, speed: true }, 300)).toBe(100);
  });
});

describe('speed mode: a missed turn is called for the player at 10 s', () => {
  for (const size of [5, 6] as const) {
    it(`${size}x${size}: shows 10 s, then auto-calls once it and the grace are over, every turn`, () => {
      const party = room();
      gameEngine.updateSettings(party.roomCode, 'ann', { speed: true, ...(size === 6 ? { boardSize: 6 } : {}) });
      start(party, size);
      const turn = currentTurn(party);
      expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + 10_000);
      vi.advanceTimersByTime(10_000 + TURN_GRACE_MS - 1);
      expect(party.calls).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(party.calls).toEqual([expect.objectContaining({ byUserId: turn, auto: true })]);
      expect(party.calls[0].number).toBeLessThanOrEqual(size * size);
      // The next turn gets the same 10 s.
      expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + 10_000);
      vi.advanceTimersByTime(10_000 + TURN_GRACE_MS);
      expect(party.calls).toHaveLength(2);
      expect(party.calls.every((c) => c.auto)).toBe(true);
    });
  }

  it('a last-moment tap at 10 s still lands (the grace window)', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    start(party);
    const turn = currentTurn(party);
    vi.advanceTimersByTime(10_000 + TURN_GRACE_MS - 100);
    gameEngine.callNumber(party.roomCode, turn, 7);
    expect(party.calls).toEqual([expect.objectContaining({ byUserId: turn, number: 7, auto: false })]);
  });

  it('the auto-call is the same at the default 30 s when Speed is off', () => {
    const party = room();
    start(party);
    expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + 30_000);
    expect(TURN_TIMEOUT_MS).toBe(30_000);
  });

  it('an away player keeps the short auto-call delay in a Speed room', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    start(party);
    const away = currentTurn(party);
    party.players.get(away)!.away = true;
    party.players.get(away)!.connected = false;
    gameEngine.scheduleTurnTimer(party);
    expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + AWAY_TURN_DELAY_MS);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calls).toEqual([expect.objectContaining({ byUserId: away, auto: true })]);
  });

  it('a shortened base timeout (tests) is scaled to a third in Speed', () => {
    configureTiming({ turnTimeoutMs: 600, turnGraceMs: 0 });
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    start(party);
    expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + 200);
  });
});

describe('speed mode: stays through the room\'s life', () => {
  it('Play again keeps Speed and the host\'s earlier values', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 });
    gameEngine.updateSettings(party.roomCode, 'ann', { speed: true });
    start(party);
    for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, currentTurn(party), n);
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off', speed: true });
  });
});
