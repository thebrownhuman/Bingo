import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { AUTO_START_HOST_ONLY_ERROR, AUTO_START_MS, AUTO_START_SETUP_ONLY_ERROR, DEFAULT_TIMING, configureTiming, gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from '../party/room.snapshot';
import { PartyState } from '../types';

/** Auto-start: once everyone in setup is ready, the server starts the game after a short countdown. */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

/** Every status the room was broadcast with, in order. */
let broadcasts: { roomCode: string; status: string; autoStartAt: number | null }[] = [];
let detachDriver: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  broadcasts = [];
  gameEngine.onStateChange((party) => {
    const state = gameEngine.toPublicState(party, party.adminUserId);
    broadcasts.push({ roomCode: party.roomCode, status: state.status, autoStartAt: state.autoStartAt });
  });
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
  gameEngine.onNotice(() => {});
  detachDriver = gameEngine.setBotDriver({ assertCapacity: () => {}, attach: () => {}, isPlaying: () => true });
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  gameEngine.stopAllTimers();
  detachDriver?.();
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Every change goes out like the socket layer sends it. */
function publish(party: PartyState): void {
  gameEngine.publishStateChange(party);
}

/** Ann hosts; the others join. Nobody is ready yet. */
function room(...others: string[]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  publish(party);
  for (const id of others) {
    gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
    publish(party);
  }
  return party;
}

function ready(party: PartyState, ...ids: string[]): void {
  for (const id of ids) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
    publish(party);
  }
}

function countdown(party: PartyState): number | null {
  return gameEngine.toPublicState(party, 'ann').autoStartAt;
}

describe('auto-start: when the countdown runs', () => {
  it('starts once every player is ready, and the state carries the deadline', () => {
    const party = room('bob');
    ready(party, 'ann');
    expect(countdown(party)).toBeNull();
    ready(party, 'bob');
    const at = Date.now() + AUTO_START_MS;
    expect(countdown(party)).toBe(at);
    expect(gameEngine.toPublicState(party, 'bob')).toMatchObject({ autoStartAt: at, autoStartHeld: false });
    // The broadcast that went out for Bob's ready already had it.
    expect(broadcasts[broadcasts.length - 1]).toMatchObject({ status: 'setup', autoStartAt: at });
  });

  it('never runs for a host alone, however ready', () => {
    const party = room();
    ready(party, 'ann');
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS * 3);
    expect(party.status).toBe('setup');
  });

  it('fires into the real start: turn order, a turn timer, and one broadcast of the game', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(AUTO_START_MS - 1);
    expect(party.status).toBe('setup');
    vi.advanceTimersByTime(1);
    expect(party.status).toBe('in_progress');
    expect([...party.turnOrder].sort()).toEqual(['ann', 'bob']);
    expect(gameEngine.toPublicState(party, 'ann')).toMatchObject({ autoStartAt: null, turnEndsAt: expect.any(Number) });
    expect(broadcasts.filter((b) => b.status === 'in_progress')).toHaveLength(1);
    expect(party.lastHumanActivityAt).toBe(Date.now());
  });

  it('practice rooms (you vs a bot) start by themselves too', () => {
    const party = room();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'normal');
    publish(party);
    ready(party, botUserId, 'ann');
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
  });

  it('the duration comes from timing (one constant by default)', () => {
    expect(DEFAULT_TIMING.autoStartMs).toBe(AUTO_START_MS);
    expect(AUTO_START_MS).toBe(5_000);
    configureTiming({ autoStartMs: 2_000 });
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(2_000);
    expect(party.status).toBe('in_progress');
  });

  it('waits while no person is connected, and counts down once someone is back', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    for (const id of ['ann', 'bob']) {
      gameEngine.handleDisconnect(party.roomCode, id, publish);
      publish(party);
    }
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('setup');
    const back = gameEngine.heartbeat(party.roomCode, 'bob')!;
    publish(back);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
  });
});

describe('auto-start: what stops it, and starting again from the full time', () => {
  it('a player un-readying stops it at once; readying again restarts from 5 s', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(3_000);
    gameEngine.unsetReady(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS * 2);
    expect(party.status).toBe('setup');
    // Rearranging needs un-ready first, so it is covered by this too.
    gameEngine.randomizeLayout(party.roomCode, 'bob');
    gameEngine.setReady(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
  });

  it('someone joining stops it (they are not ready)', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(2_000);
    gameEngine.joinParty(party.roomCode, 'cy', 'Cy', 'player');
    publish(party);
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('setup');
    ready(party, 'cy');
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
  });

  it('someone leaving restarts it from the full time (or stops it below 2 players)', () => {
    const party = room('bob', 'cy');
    ready(party, 'ann', 'bob', 'cy');
    vi.advanceTimersByTime(3_000);
    gameEngine.leaveParty(party.roomCode, 'cy');
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS - 1);
    expect(party.status).toBe('setup');
    gameEngine.leaveParty(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS * 2);
    expect(party.status).toBe('setup');
  });

  it('a kick restarts it from the full time', () => {
    const party = room('bob', 'cy');
    ready(party, 'ann', 'bob', 'cy');
    vi.advanceTimersByTime(4_000);
    gameEngine.kickPlayer(party.roomCode, 'ann', 'cy');
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(1_000);
    expect(party.status).toBe('setup');
    vi.advanceTimersByTime(AUTO_START_MS - 1_000);
    expect(party.status).toBe('in_progress');
  });

  it('a bot added stops it until the bot is ready; a bot removed restarts it', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(1_000);
    const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'normal');
    publish(party);
    expect(countdown(party)).toBeNull();
    ready(party, botUserId);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(2_000);
    gameEngine.kickPlayer(party.roomCode, 'ann', botUserId);
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
    expect(party.players.has(botUserId)).toBe(false);
  });

  it('a settings change restarts it from the full time, so everyone sees the new rules', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(4_000);
    gameEngine.updateSettings(party.roomCode, 'ann', { turnSeconds: 60 });
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(4_999);
    expect(party.status).toBe('setup');
    vi.advanceTimersByTime(1);
    expect(party.status).toBe('in_progress');
  });

  it('a change that keeps the same seats and settings leaves the deadline alone', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    const at = countdown(party);
    vi.advanceTimersByTime(2_000);
    gameEngine.heartbeat(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBe(at);
  });

  it('a start refused at fire time does nothing and keeps waiting', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const party = room('bob');
    ready(party, 'ann', 'bob');
    // Something changed without a broadcast: the fire-time check catches it.
    party.players.get('bob')!.ready = false;
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('setup');
    expect(warn).toHaveBeenCalledTimes(1);
    // Everyone is told: no countdown on screen.
    expect(countdown(party)).toBeNull();
    expect(broadcasts[broadcasts.length - 1]).toMatchObject({ status: 'setup', autoStartAt: null });
    vi.advanceTimersByTime(AUTO_START_MS * 3);
    expect(warn).toHaveBeenCalledTimes(1);
    // Once it holds again, a fresh countdown.
    gameEngine.setReady(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
    warn.mockRestore();
  });
});

describe('auto-start: the host buttons', () => {
  it('Start now (the host Start) starts at once and the countdown never fires afterwards', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(1_000);
    gameEngine.startGame(party.roomCode, 'ann');
    publish(party);
    expect(party.status).toBe('in_progress');
    expect(countdown(party)).toBeNull();
    const order = [...party.turnOrder];
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.turnOrder).toEqual(order);
    expect(broadcasts.filter((b) => b.status === 'in_progress')).toHaveLength(1);
  });

  it('Wait holds auto-start for this setup round; the host starts by hand', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(2_000);
    gameEngine.holdAutoStart(party.roomCode, 'ann');
    publish(party);
    expect(gameEngine.toPublicState(party, 'bob')).toMatchObject({ autoStartAt: null, autoStartHeld: true });
    vi.advanceTimersByTime(AUTO_START_MS * 4);
    expect(party.status).toBe('setup');
    // Un-ready and ready again: still held.
    gameEngine.unsetReady(party.roomCode, 'bob');
    publish(party);
    gameEngine.setReady(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS * 2);
    expect(party.status).toBe('setup');
    gameEngine.startGame(party.roomCode, 'ann');
    expect(party.status).toBe('in_progress');
  });

  it('only the host can Wait, and only in setup', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    expect(() => gameEngine.holdAutoStart(party.roomCode, 'bob')).toThrow(AUTO_START_HOST_ONLY_ERROR);
    expect(countdown(party)).not.toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(() => gameEngine.holdAutoStart(party.roomCode, 'ann')).toThrow(AUTO_START_SETUP_ONLY_ERROR);
  });

  it('the hold stays with the room when the host role moves', () => {
    const party = room('bob', 'cy');
    gameEngine.holdAutoStart(party.roomCode, 'ann');
    gameEngine.transferHost(party.roomCode, 'ann', 'bob');
    ready(party, 'ann', 'bob', 'cy');
    expect(countdown(party)).toBeNull();
    expect(gameEngine.toPublicState(party, 'bob').autoStartHeld).toBe(true);
  });
});

describe('auto-start: later rounds and the room ending', () => {
  /** Plays the game out: identity boards for everyone, so the first player to call wins on 5 lines. */
  function playToTheEnd(party: PartyState): void {
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    publish(party);
  }

  it('Play again counts down again, even after the host held the last round', () => {
    const party = room('bob');
    gameEngine.holdAutoStart(party.roomCode, 'ann');
    ready(party, 'ann', 'bob');
    gameEngine.startGame(party.roomCode, 'ann');
    publish(party);
    playToTheEnd(party);
    expect(party.status).toBe('finished');
    gameEngine.restartGame(party.roomCode, 'ann');
    publish(party);
    expect(gameEngine.toPublicState(party, 'ann').autoStartHeld).toBe(false);
    expect(countdown(party)).toBeNull();
    ready(party, 'ann', 'bob');
    expect(countdown(party)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
  });

  it('End game goes back to setup with auto-start on again', () => {
    const party = room('bob');
    gameEngine.holdAutoStart(party.roomCode, 'ann');
    ready(party, 'ann', 'bob');
    gameEngine.startGame(party.roomCode, 'ann');
    gameEngine.endGame(party.roomCode, 'ann');
    publish(party);
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('in_progress');
  });

  it('closing the room clears its countdown: no timer left, nothing fires', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    expect(vi.getTimerCount()).toBe(1);
    gameEngine.closeByHost(party.roomCode, 'ann');
    expect(vi.getTimerCount()).toBe(0);
    expect(gameEngine.autoStartAt(party.roomCode)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(party.status).toBe('setup');
  });

  it('the last person leaving (room closes) clears the countdown too', () => {
    const party = room('bob');
    const { botUserId } = gameEngine.addBot(party.roomCode, 'ann', 'normal');
    ready(party, 'ann', 'bob', botUserId);
    gameEngine.leaveParty(party.roomCode, 'bob');
    publish(party);
    expect(countdown(party)).not.toBeNull();
    gameEngine.closeParty(party);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stopAllTimers (shutdown) clears every countdown', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    gameEngine.stopAllTimers();
    expect(vi.getTimerCount()).toBe(0);
    expect(countdown(party)).toBeNull();
  });
});

describe('auto-start: across a server restart', () => {
  /** Snapshots the room, forgets everything in memory, and restores it like a fresh boot. */
  function restart(party: PartyState): PartyState {
    const file = { version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: snapshotBody(party) };
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(JSON.parse(JSON.stringify(file)), party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    gameEngine.restoreParty(parsed.party);
    return parsed.party;
  }

  it('the countdown is never saved; a fresh one starts once a player is back', () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    vi.advanceTimersByTime(4_000);
    expect(JSON.stringify(snapshotBody(party))).not.toContain('autoStart');
    const restored = restart(party);
    expect(restored.status).toBe('setup');
    expect(countdown(restored)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(restored.status).toBe('setup');
    publish(gameEngine.heartbeat(restored.roomCode, 'ann')!);
    expect(countdown(restored)).toBe(Date.now() + AUTO_START_MS);
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(restored.status).toBe('in_progress');
  });

  it("the host's Wait survives a restart", () => {
    const party = room('bob');
    ready(party, 'ann', 'bob');
    gameEngine.holdAutoStart(party.roomCode, 'ann');
    expect(snapshotBody(party).autoStartHeld).toBe(true);
    const restored = restart(party);
    expect(restored.autoStartHeld).toBe(true);
    publish(gameEngine.heartbeat(restored.roomCode, 'ann')!);
    expect(countdown(restored)).toBeNull();
    vi.advanceTimersByTime(AUTO_START_MS);
    expect(restored.status).toBe('setup');
  });

  it('a snapshot with a bad autoStartHeld is refused', () => {
    const party = room('bob');
    const body = { ...snapshotBody(party), autoStartHeld: 'yes' };
    const parsed = parseRoomSnapshot({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: body }, party.roomCode);
    expect(parsed.ok).toBe(false);
  });
});
