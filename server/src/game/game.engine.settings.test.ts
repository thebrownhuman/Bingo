import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { AWAY_TURN_DELAY_MS, DEFAULT_TIMING, TURN_GRACE_MS, TURN_TIMEOUT_MS, configureTiming, gameEngine } from './game.engine';
import { newGuestId } from '../guest/guest.identity';
import { partyStore } from '../party/party.store';
import {
  BOT_SPEED_ERROR,
  SETTINGS_EMPTY_ERROR,
  SETTINGS_HOST_ONLY_ERROR,
  SETTINGS_SETUP_ONLY_ERROR,
  TURN_SECONDS_ERROR,
  turnTimeoutFor,
} from '../party/room.settings';
import { DEFAULT_ROOM_SETTINGS, PartyState } from '../types';

/** Room settings: the host's turn limit and bot pace, chosen in setup. */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...IDENTITY].reverse();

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

/** Ann hosts, Bob joins. */
function room(): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
  return party;
}

function start(party: PartyState): void {
  gameEngine.setLayout(party.roomCode, 'ann', IDENTITY);
  gameEngine.setLayout(party.roomCode, 'bob', REVERSED);
  for (const id of ['ann', 'bob']) gameEngine.setReady(party.roomCode, id);
  gameEngine.startGame(party.roomCode, 'ann');
}

function currentTurn(party: PartyState): string {
  return party.turnOrder[party.currentTurnIndex];
}

/** Plays Ann and Bob's boards (identity vs reversed) until somebody wins. */
function playToTheEnd(party: PartyState): void {
  for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, currentTurn(party), n);
}

describe('room settings: defaults and who can change them', () => {
  it('a new room starts on the defaults, and every player sees them', () => {
    const party = room();
    expect(party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(gameEngine.toPublicState(party, 'bob').settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
  });

  it('the host changes either setting or both, and the public state follows', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 });
    expect(party.settings).toEqual({ turnSeconds: 15, botSpeed: 'normal', hints: 'off' });
    gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed: 'fast' });
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 90, botSpeed: 'relaxed' });
    expect(gameEngine.toPublicState(party, 'bob').settings).toEqual({ turnSeconds: 90, botSpeed: 'relaxed', hints: 'off' });
  });

  it('the public state is a copy: changing it does not change the room', () => {
    const party = room();
    const view = gameEngine.toPublicState(party, 'bob');
    view.settings.turnSeconds = 90;
    expect(party.settings.turnSeconds).toBe(30);
  });

  it('refuses unknown values with a clear message and changes nothing', () => {
    const party = room();
    for (const turnSeconds of [0, 10, 45, 120, '30', 30.5, null, -15]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds })).toThrow(TURN_SECONDS_ERROR);
    }
    for (const botSpeed of ['slow', 'FAST', '', 1, null]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed })).toThrow(BOT_SPEED_ERROR);
    }
    // A good value next to a bad one: nothing changes.
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15, botSpeed: 'warp' })).toThrow(BOT_SPEED_ERROR);
    for (const patch of [{}, null, undefined, 'fast', [15], { speed: 'fast' }]) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'ann', patch)).toThrow(SETTINGS_EMPTY_ERROR);
    }
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(notices).not.toHaveBeenCalled();
  });

  it('only the host can change them: not another player, not a guest, not someone outside the room', () => {
    const party = room();
    const guestId = newGuestId();
    gameEngine.joinParty(party.roomCode, guestId, 'Gus', 'player', { guest: true });
    for (const who of ['bob', guestId, 'stranger', '']) {
      expect(() => gameEngine.updateSettings(party.roomCode, who, { turnSeconds: 15 })).toThrow(SETTINGS_HOST_ONLY_ERROR);
    }
    expect(party.settings).toEqual(DEFAULT_ROOM_SETTINGS);
  });

  it('a new host after a hand-off can change them', () => {
    const party = room();
    gameEngine.leaveParty(party.roomCode, 'ann');
    expect(party.adminUserId).toBe('bob');
    gameEngine.updateSettings(party.roomCode, 'bob', { turnSeconds: 60 });
    expect(party.settings.turnSeconds).toBe(60);
  });

  it('they lock once the game starts, and stay locked on the results screen', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 });
    start(party);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    playToTheEnd(party);
    expect(party.status).toBe('finished');
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed: 'fast' })).toThrow(SETTINGS_SETUP_ONLY_ERROR);
    expect(party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off' });
  });

  it('a missing room gives the usual error', () => {
    expect(() => gameEngine.updateSettings('ZZZZ', 'ann', { turnSeconds: 15 })).toThrow('Room not found.');
  });
});

describe('room settings: notices', () => {
  it('everyone but the host hears what changed; bots hear nothing', () => {
    const party = room();
    gameEngine.joinParty(party.roomCode, 'cat', 'Cat', 'player');
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 });
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices).toHaveBeenCalledWith(party.roomCode, 'Ann set the turn limit to 15 seconds.', ['bob', 'cat']);
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 90, botSpeed: 'fast' });
    // No bot seated: the bot speed is saved but not announced.
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, 'Ann set the turn limit to 90 seconds.', ['bob', 'cat']);
    expect(party.settings.botSpeed).toBe('fast');
  });

  it('a bot speed change is announced only with a bot seated', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed: 'relaxed' });
    expect(notices).not.toHaveBeenCalled();
    expect(party.settings.botSpeed).toBe('relaxed');
    // A driver that only accepts the seat: enough for the engine to seat a bot.
    const detach = gameEngine.setBotDriver({ assertCapacity: () => {}, attach: () => {}, isPlaying: () => true });
    try {
      gameEngine.addBot(party.roomCode, 'ann', 'normal');
    } finally {
      detach();
    }
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60, botSpeed: 'fast' });
    expect(notices).toHaveBeenLastCalledWith(
      party.roomCode,
      'Ann set the turn limit to 60 seconds and bot speed to fast.',
      ['bob']
    );
  });

  it('a change to the value already set sends no notice', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 30, botSpeed: 'normal' });
    expect(notices).not.toHaveBeenCalled();
  });

  it('a host alone in the room hears nothing', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 });
    expect(notices).not.toHaveBeenCalled();
  });
});

describe('room settings: the turn timer', () => {
  it('scales the base timeout, and the default keeps it exactly', () => {
    expect(turnTimeoutFor({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' }, TURN_TIMEOUT_MS)).toBe(30_000);
    expect(turnTimeoutFor({ turnSeconds: 15, botSpeed: 'normal', hints: 'off' }, TURN_TIMEOUT_MS)).toBe(15_000);
    expect(turnTimeoutFor({ turnSeconds: 60, botSpeed: 'normal', hints: 'off' }, TURN_TIMEOUT_MS)).toBe(60_000);
    expect(turnTimeoutFor({ turnSeconds: 90, botSpeed: 'normal', hints: 'off' }, TURN_TIMEOUT_MS)).toBe(90_000);
    // Tests that shorten the base keep their exact value at 30 s.
    expect(turnTimeoutFor({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' }, 333)).toBe(333);
    expect(turnTimeoutFor({ turnSeconds: 15, botSpeed: 'normal', hints: 'off' }, 300)).toBe(150);
  });

  it('at the default, a silent player is auto-called after 30 s, as before', () => {
    const party = room();
    start(party);
    const turn = currentTurn(party);
    expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + 30_000);
    vi.advanceTimersByTime(30_000 + TURN_GRACE_MS - 1);
    expect(party.calls).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(party.calls).toEqual([expect.objectContaining({ byUserId: turn, auto: true })]);
  });

  for (const seconds of [15, 60, 90] as const) {
    it(`with a ${seconds} s limit, a silent player is auto-called after ${seconds} s, every turn`, () => {
      const party = room();
      gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: seconds });
      start(party);
      expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + seconds * 1000);
      // Auto-called once the shown limit and the grace for an in-flight tap are both over.
      vi.advanceTimersByTime(seconds * 1000 + TURN_GRACE_MS - 1);
      expect(party.calls).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(party.calls).toHaveLength(1);
      // The next turn gets the same window.
      vi.advanceTimersByTime(seconds * 1000 + TURN_GRACE_MS - 1);
      expect(party.calls).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(party.calls).toHaveLength(2);
      expect(party.calls.every((c) => c.auto)).toBe(true);
    });
  }

  it('an away player keeps the short auto-call delay whatever the limit', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 90 });
    start(party);
    const away = currentTurn(party);
    party.players.get(away)!.away = true;
    party.players.get(away)!.connected = false;
    gameEngine.scheduleTurnTimer(party);
    expect(gameEngine.toPublicState(party, 'ann').turnEndsAt).toBe(Date.now() + AWAY_TURN_DELAY_MS);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calls).toEqual([expect.objectContaining({ byUserId: away, auto: true })]);
  });

  it('a shortened base timeout (tests) is scaled too', () => {
    configureTiming({ turnTimeoutMs: 600, turnGraceMs: 0 });
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15 });
    start(party);
    vi.advanceTimersByTime(299);
    expect(party.calls).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(party.calls).toHaveLength(1);
  });
});

describe('room settings: carried over', () => {
  it('Play again keeps them, and the next game uses them', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 15, botSpeed: 'fast' });
    start(party);
    playToTheEnd(party);
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.status).toBe('setup');
    expect(party.settings).toEqual({ turnSeconds: 15, botSpeed: 'fast', hints: 'off' });
    // Unlocked again for the next round.
    gameEngine.updateSettings(party.roomCode, 'ann', { botSpeed: 'relaxed' });
    start(party);
    expect(gameEngine.toPublicState(party, 'bob').turnEndsAt).toBe(Date.now() + 15_000);
  });

  it('End game keeps them too', () => {
    const party = room();
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 90 });
    start(party);
    gameEngine.endGame(party.roomCode, 'ann');
    expect(party.settings).toEqual({ turnSeconds: 90, botSpeed: 'normal', hints: 'off' });
  });

  it('each room has its own settings', () => {
    const a = room();
    const b = gameEngine.createParty('cat', 'Cat', 'admin');
    gameEngine.updateSettings(a.roomCode, 'ann', { turnSeconds: 15 });
    expect(b.settings).toEqual(DEFAULT_ROOM_SETTINGS);
  });
});
