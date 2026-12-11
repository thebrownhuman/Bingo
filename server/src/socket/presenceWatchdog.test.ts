import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, HEARTBEAT_TIMEOUT_MS, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { PartyState } from '../types';
import { LoopDelaySource, STALL_CREDIT_THRESHOLD_MS, StallDetector, creditStall, startPresenceWatchdog } from './presenceWatchdog';

const INTERVAL_MS = 1_000;
/**
 * The detector reads a monotonic clock. Under fake timers the faked Date
 * stands in for it: advancing timers or "stalling" moves both together, the
 * way a real stall moves both clocks.
 */
const monotonic = () => Date.now();
const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

function startedParty(userIds: string[]): PartyState {
  const [admin, ...others] = userIds;
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, admin);
  return party;
}

/** Freezes the whole process for `ms`, as a GC pause or a blocking call would: the clock moves, no timer or socket event runs. */
function stall(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** Every player pings (the client sends one every 2 s). */
function pingAll(party: PartyState): void {
  for (const id of party.players.keys()) gameEngine.heartbeat(party.roomCode, id);
}

/** A fake monitorEventLoopDelay that reports whatever the test sets. */
function fakeLoopDelay(): LoopDelaySource & { set(ms: number): void } {
  let max = 0;
  return { maxMs: () => max, reset: () => (max = 0), stop: () => undefined, set: (ms: number) => (max = ms) };
}

const logs: string[] = [];
let stopWatchdog: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  logs.length = 0;
  gameEngine.onStateChange(() => {});
  gameEngine.onPlayerRemoved(() => {});
  gameEngine.onPartyClosed(() => {});
});

afterEach(() => {
  stopWatchdog?.();
  stopWatchdog = null;
  for (const party of partyStore.all()) {
    gameEngine.clearTurnTimer(party.roomCode);
    gameEngine.clearAbandonTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    partyStore.remove(party.roomCode);
  }
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('StallDetector', () => {
  it('reports nothing for ticks on time or a little late', () => {
    const detector = new StallDetector(INTERVAL_MS, null, monotonic);
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(detector.sample()).toBe(0);
    vi.advanceTimersByTime(INTERVAL_MS + STALL_CREDIT_THRESHOLD_MS - 1);
    expect(detector.sample()).toBe(0);
  });

  it('reports how late a tick ran', () => {
    const detector = new StallDetector(INTERVAL_MS, null, monotonic);
    vi.advanceTimersByTime(INTERVAL_MS + 8_000);
    expect(detector.sample()).toBe(8_000);
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(detector.sample()).toBe(0);
  });

  it('ignores a wall-clock step: only the monotonic clock counts', () => {
    let mono = 0;
    const detector = new StallDetector(INTERVAL_MS, null, () => mono);
    // NTP jumps the wall clock 30 s ahead; the monotonic clock moves one tick.
    vi.setSystemTime(Date.now() + 30_000);
    mono += INTERVAL_MS;
    expect(detector.sample()).toBe(0);
    mono += INTERVAL_MS + 5_000;
    expect(detector.sample()).toBe(5_000);
  });

  it('defaults to performance.now, not Date.now', () => {
    const detector = new StallDetector(INTERVAL_MS);
    vi.setSystemTime(Date.now() + 60_000);
    // performance is not faked here: the jump in Date is invisible to the detector.
    expect(detector.sample()).toBe(0);
  });

  it('reports a stall the event-loop delay histogram saw even when the tick was on time', () => {
    const delay = fakeLoopDelay();
    const detector = new StallDetector(INTERVAL_MS, delay, monotonic);
    vi.advanceTimersByTime(INTERVAL_MS);
    delay.set(7_500);
    expect(detector.sample()).toBe(7_500);
    // The histogram is reset after each sample.
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(detector.sample()).toBe(0);
  });
});

describe('creditStall', () => {
  it('moves human players forward by the stall, never past now, and leaves bots alone', () => {
    const party = startedParty(['a', 'b']);
    const now = Date.now();
    party.players.get('a')!.lastSeenAt = now - 9_000;
    party.players.get('b')!.lastSeenAt = now - 2_000;
    creditStall(8_000, now);
    expect(party.players.get('a')!.lastSeenAt).toBe(now - 1_000);
    expect(party.players.get('b')!.lastSeenAt).toBe(now);
  });
});

describe('presence watchdog across an event-loop stall', () => {
  it('a 10 s stall does not mark anyone disconnected, away or auto-called', () => {
    stopWatchdog = startPresenceWatchdog(INTERVAL_MS, { loopDelay: null, monotonicNow: monotonic, log: (m) => logs.push(m) });
    const party = startedParty(['a', 'b', 'c']);
    const calledBefore = party.calledNumbers.length;

    // Normal play: pings every 2 s keep everyone connected.
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(2_000);
      pingAll(party);
    }
    stall(10_000);
    // The overdue watchdog tick runs first; the pings queued during the stall only land after it.
    // (A ping would undo a wrong disconnect, so check before they land.)
    vi.advanceTimersByTime(INTERVAL_MS);
    for (const player of party.players.values()) {
      expect(player.connected).toBe(true);
      expect(player.away).toBe(false);
    }
    expect(party.calledNumbers.length).toBe(calledBefore);
    pingAll(party);
    expect(logs.some((m) => m.includes('stalled'))).toBe(true);

    // Long after the grace, still nobody away.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(2_000);
      pingAll(party);
    }
    for (const player of party.players.values()) expect(player.away).toBe(false);
  });

  it('without the credit the same stall would have looked like everyone leaving (control)', () => {
    const party = startedParty(['a', 'b', 'c']);
    vi.advanceTimersByTime(2_000);
    pingAll(party);
    stall(10_000);
    const stale = [...party.players.values()].filter((p) => Date.now() - p.lastSeenAt > HEARTBEAT_TIMEOUT_MS);
    expect(stale).toHaveLength(3);
  });

  it('a stall seen only by the loop-delay histogram is credited too', () => {
    const delay = fakeLoopDelay();
    stopWatchdog = startPresenceWatchdog(INTERVAL_MS, { loopDelay: delay, monotonicNow: monotonic, log: (m) => logs.push(m) });
    const party = startedParty(['a', 'b']);
    vi.advanceTimersByTime(2_000);
    pingAll(party);

    // A stall inside the watchdog's own tick can leave the next tick on time
    // while the pings it held back are 8 s old. Only the histogram saw it.
    for (const player of party.players.values()) player.lastSeenAt = Date.now() - 8_000;
    delay.set(9_000);
    vi.advanceTimersByTime(INTERVAL_MS);
    for (const player of party.players.values()) expect(player.connected).toBe(true);
    expect(logs.some((m) => m.includes('9000 ms'))).toBe(true);
  });

  it('a player who really went silent is still marked disconnected, then away, only later by the stall', () => {
    stopWatchdog = startPresenceWatchdog(INTERVAL_MS, { loopDelay: null, monotonicNow: monotonic, log: (m) => logs.push(m) });
    const party = startedParty(['a', 'b']);
    vi.advanceTimersByTime(2_000);
    pingAll(party);

    stall(5_000);
    vi.advanceTimersByTime(INTERVAL_MS);
    gameEngine.heartbeat(party.roomCode, 'a'); // b's phone is gone: only a pings from here on.
    expect(party.players.get('b')!.connected).toBe(true);

    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(2_000);
      gameEngine.heartbeat(party.roomCode, 'a');
    }
    expect(party.players.get('b')!.connected).toBe(false);
    expect(party.players.get('a')!.connected).toBe(true);

    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(2_000);
      gameEngine.heartbeat(party.roomCode, 'a');
    }
    expect(party.players.get('b')!.away).toBe(true);
    expect(party.players.get('a')!.away).toBe(false);
  });

  it('stops cleanly: no tick runs after stop', () => {
    const delay = fakeLoopDelay();
    const stopSpy = vi.spyOn(delay, 'stop');
    const stop = startPresenceWatchdog(INTERVAL_MS, { loopDelay: delay, monotonicNow: monotonic, log: (m) => logs.push(m) });
    stop();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('presence watchdog sends idle setup bots home', () => {
  it('a setup room with only heartbeats for the idle timeout loses its bots, with a notice; the people stay', () => {
    const playing = new Set<string>();
    const detach = gameEngine.setBotDriver({
      assertCapacity: () => {},
      attach: (roomCode, userId) => void playing.add(`${roomCode}:${userId}`),
      isPlaying: (roomCode, userId) => playing.has(`${roomCode}:${userId}`),
    });
    const notices: string[] = [];
    gameEngine.onNotice((_room, message) => notices.push(message));
    try {
      configureTiming({ idleSetupBotsMs: 5_000 });
      const party = gameEngine.createParty('host', 'HOST', 'admin');
      const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'easy');
      stopWatchdog = startPresenceWatchdog(INTERVAL_MS, { loopDelay: fakeLoopDelay(), monotonicNow: monotonic, log: (m) => logs.push(m) });

      // Heartbeats keep the host connected but are not activity.
      for (let s = 0; s < 4; s++) {
        pingAll(party);
        vi.advanceTimersByTime(INTERVAL_MS);
      }
      expect(party.players.has(botUserId)).toBe(true);
      for (let s = 0; s < 3; s++) {
        pingAll(party);
        vi.advanceTimersByTime(INTERVAL_MS);
      }
      expect(party.players.has(botUserId)).toBe(false);
      expect(party.players.has('host')).toBe(true);
      expect(partyStore.get(party.roomCode)).toBe(party);
      expect(notices).toEqual([expect.stringContaining('The practice bot left')]);
    } finally {
      gameEngine.onNotice(() => {});
      detach();
    }
  });
});
