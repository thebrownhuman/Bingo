import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import {
  ABANDONED_GAME_MS,
  AWAY_TURN_DELAY_MS,
  DEFAULT_TIMING,
  DISCONNECT_GRACE_MS,
  JOIN_ERROR,
  MAX_PLAYERS,
  QUIT_REJOIN_ERROR,
  TURN_GRACE_MS,
  TURN_TIMEOUT_MS,
  configureTiming,
  gameEngine,
} from './game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { PartyState } from '../types';

/**
 * Regression tests for the room rules: up to 8 players, the host's End game,
 * away players (a lapsed disconnect grace keeps you in the game), the
 * abandoned-game timeout, and the call log.
 */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/** 22..25 on the main diagonal: with 1..20 plus any one of 21..25 called this board has at most 2 lines, while IDENTITY has 5. */
const LOSER = (() => {
  const layout: number[] = [];
  const high = new Map([[0, 22], [6, 23], [12, 24], [18, 25]]);
  let next = 1;
  for (let i = 0; i < 25; i++) layout.push(high.get(i) ?? next++);
  return layout;
})();
/** Long enough that the normal turn timer never fires inside a test that doesn't want it to. */
const NEVER_MS = 60 * 60_000;

function setupParty(userIds: string[]): PartyState {
  const [admin, ...others] = userIds;
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  return party;
}

/** Starts a game; everyone gets IDENTITY unless `layouts` says otherwise. */
function startedParty(userIds: string[], layouts: Record<string, number[]> = {}): PartyState {
  const party = setupParty(userIds);
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, layouts[id] ?? IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, userIds[0]);
  return party;
}

const currentTurn = (party: PartyState) => party.turnOrder[party.currentTurnIndex];
const turnEndsAt = (party: PartyState) => gameEngine.toPublicState(party, party.adminUserId).turnEndsAt;

/** Drops the player and lets the whole disconnect grace run out. */
function goAway(party: PartyState, userId: string): void {
  gameEngine.handleDisconnect(party.roomCode, userId, () => {});
  vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
}

/** Keeps these players' heartbeats fresh, as a real client's pings would. */
function ping(party: PartyState, ...userIds: string[]): void {
  for (const id of userIds) gameEngine.heartbeat(party.roomCode, id);
}

const removed = vi.fn();
const closed = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(userStore.recordGame).mockReset();
  removed.mockReset();
  closed.mockReset();
  gameEngine.onPlayerRemoved(removed);
  gameEngine.onPartyClosed(closed);
  gameEngine.onStateChange(() => {});
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('max players', () => {
  it('is 8: eight players join, a ninth is turned away', () => {
    expect(MAX_PLAYERS).toBe(8);
    const ids = Array.from({ length: 8 }, (_, i) => `p${i + 1}`);
    const party = setupParty(ids);
    expect(party.maxPlayers).toBe(8);
    expect(party.players.size).toBe(8);
    expect(() => gameEngine.joinParty(party.roomCode, 'p9', 'P9', 'player')).toThrow(JOIN_ERROR);
    expect(party.players.has('p9')).toBe(false);
    expect(gameEngine.toPublicState(party, 'p1').maxPlayers).toBe(8);
  });

  it('clamps a requested room size to 2..8', () => {
    expect(gameEngine.createParty('big', 'BIG', 'admin', 99).maxPlayers).toBe(8);
    expect(gameEngine.createParty('small', 'SMALL', 'admin', 1).maxPlayers).toBe(2);
    expect(gameEngine.createParty('odd', 'ODD', 'admin', 7.5).maxPlayers).toBe(8);
  });

  it('a full room of 8 starts a game with all 8 in the turn order', () => {
    const ids = Array.from({ length: 8 }, (_, i) => `p${i + 1}`);
    const party = startedParty(ids);
    expect(party.status).toBe('in_progress');
    expect(new Set(party.turnOrder)).toEqual(new Set(ids));
  });
});

describe('host ends the game (endGame)', () => {
  it('only the host, and only while a game is in progress', () => {
    const party = setupParty(['a', 'b']);
    expect(() => gameEngine.endGame(party.roomCode, 'a')).toThrow('There is no game in progress to end.');
    for (const id of ['a', 'b']) {
      gameEngine.setLayout(party.roomCode, id, IDENTITY);
      gameEngine.setReady(party.roomCode, id);
    }
    gameEngine.startGame(party.roomCode, 'a');
    expect(() => gameEngine.endGame(party.roomCode, 'b')).toThrow('Only the host can end the game.');
    expect(() => gameEngine.endGame('ZZZZ', 'a')).toThrow('Room not found.');
    expect(party.status).toBe('in_progress');

    gameEngine.quitGame(party.roomCode, 'b');
    expect(party.status).toBe('finished');
    expect(() => gameEngine.endGame(party.roomCode, 'a')).toThrow('There is no game in progress to end.');
  });

  it('goes back to setup like a restart: no winner, no history, boards cleared, everyone un-ready, timers stopped', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 7);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 8);
    ping(party, 'a', 'b', 'c');

    gameEngine.endGame(party.roomCode, 'a');

    expect(party.status).toBe('setup');
    expect(party.calledNumbers).toEqual([]);
    expect(party.calls).toEqual([]);
    expect(party.turnOrder).toEqual([]);
    expect(party.winnerUserIds).toEqual([]);
    expect(party.finishedAt).toBeNull();
    expect([...party.players.keys()]).toEqual(['a', 'b', 'c']);
    for (const p of party.players.values()) {
      expect(p.ready).toBe(false);
      expect(p.layout.every((n) => n === null)).toBe(true);
      expect(p.linesCompleted).toBe(0);
      expect(p.quit).toBe(false);
      expect(p.away).toBe(false);
    }
    const pub = gameEngine.toPublicState(party, 'b');
    expect(pub.currentTurnUserId).toBeNull();
    expect(pub.turnEndsAt).toBeNull();
    expect(removed).not.toHaveBeenCalled();
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();

    // No turn timer left behind.
    vi.advanceTimersByTime(TURN_TIMEOUT_MS * 3);
    expect(party.calledNumbers).toEqual([]);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
  });

  it("drops quit and away non-host players with reason 'ended'; earlier quit losses stay recorded", () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c', 'd']);
    gameEngine.quitGame(party.roomCode, 'c');
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('c', expect.objectContaining({ won: false }));
    goAway(party, 'd');
    expect(party.players.get('d')!.away).toBe(true);
    ping(party, 'a', 'b');
    vi.mocked(userStore.recordGame).mockClear();

    gameEngine.endGame(party.roomCode, 'a');

    expect([...party.players.keys()]).toEqual(['a', 'b']);
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'c', 'ended');
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'd', 'ended');
    expect(removed).toHaveBeenCalledTimes(2);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
  });

  it('the room can start a fresh game right after', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 3);
    ping(party, 'a', 'b');
    gameEngine.endGame(party.roomCode, 'a');
    for (const id of ['a', 'b']) {
      gameEngine.setLayout(party.roomCode, id, IDENTITY);
      gameEngine.setReady(party.roomCode, id);
    }
    gameEngine.startGame(party.roomCode, 'a');
    expect(party.status).toBe('in_progress');
    expect(party.calls).toEqual([]);
    expect(turnEndsAt(party)).toBe(Date.now() + TURN_TIMEOUT_MS);
  });

  it('the player who took over from an away host can end the game; the old host is dropped', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    goAway(party, 'a');
    expect(party.adminUserId).toBe('b');
    ping(party, 'b', 'c');
    expect(() => gameEngine.endGame(party.roomCode, 'a')).toThrow('Only the host can end the game.');

    gameEngine.endGame(party.roomCode, 'b');
    expect(party.status).toBe('setup');
    expect([...party.players.keys()]).toEqual(['b', 'c']);
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'a', 'ended');
  });
});

describe('away players (disconnect grace runs out mid-game)', () => {
  it('stay in the game as away instead of quitting', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    const order = [...party.turnOrder];

    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    expect(party.players.get('b')).toMatchObject({ connected: false, away: false });
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1);
    expect(party.players.get('b')!.away).toBe(false);
    vi.advanceTimersByTime(1);

    expect(party.players.get('b')).toMatchObject({ connected: false, away: true, quit: false });
    expect(party.players.get('b')!.layout).toEqual(IDENTITY);
    expect(party.turnOrder).toEqual(order);
    expect(party.status).toBe('in_progress');
    expect(removed).not.toHaveBeenCalled();
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
    const seen = gameEngine.toPublicState(party, 'a').players.find((p) => p.userId === 'b')!;
    expect(seen).toMatchObject({ connected: false, away: true, quit: false });
  });

  it("have their turn auto-called after the short away delay, not before", () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    const [first, away, third] = party.turnOrder;
    goAway(party, away);

    gameEngine.callNumber(party.roomCode, first, 1);
    expect(currentTurn(party)).toBe(away);
    expect(turnEndsAt(party)).toBe(Date.now() + AWAY_TURN_DELAY_MS);

    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS - 1);
    expect(party.calls).toHaveLength(1);
    vi.advanceTimersByTime(1);

    expect(party.calls).toHaveLength(2);
    expect(party.calls[1]).toMatchObject({ byUserId: away, auto: true });
    expect(currentTurn(party)).toBe(third);
    expect(turnEndsAt(party)).toBe(Date.now() + NEVER_MS);
    expect(party.players.get(away)!.quit).toBe(false);
  });

  it('going away on their own turn swaps the rest of the full window for the short delay', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    const onTurn = currentTurn(party);
    goAway(party, onTurn);
    expect(turnEndsAt(party)).toBe(Date.now() + AWAY_TURN_DELAY_MS);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calls).toEqual([expect.objectContaining({ byUserId: onTurn, auto: true })]);
  });

  it('can still win, with the win recorded for them', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c'], { a: LOSER, b: IDENTITY, c: LOSER });
    goAway(party, 'b');
    // With 1..20 called, any number left completes a fifth line for IDENTITY only.
    party.calledNumbers = Array.from({ length: 20 }, (_, i) => i + 1);
    party.currentTurnIndex = party.turnOrder.indexOf('b');
    gameEngine.scheduleTurnTimer(party);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);

    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['b']);
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('b', expect.objectContaining({ won: true }));
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('a', expect.objectContaining({ won: false }));
  });

  it('a manual call can make an away player a co-winner', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c'], { a: IDENTITY, b: IDENTITY, c: LOSER });
    goAway(party, 'b');
    party.calledNumbers = Array.from({ length: 20 }, (_, i) => i + 1);
    party.currentTurnIndex = party.turnOrder.indexOf('a');
    gameEngine.callNumber(party.roomCode, 'a', 21);
    expect(party.status).toBe('finished');
    expect(new Set(party.winnerUserIds)).toEqual(new Set(['a', 'b']));
  });

  it('are back the moment they rejoin the room or ping again', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    goAway(party, 'b');
    goAway(party, 'c');

    gameEngine.joinParty(party.roomCode, 'b', 'B', 'player');
    expect(party.players.get('b')).toMatchObject({ connected: true, away: false, quit: false });

    expect(gameEngine.heartbeat(party.roomCode, 'c')).toBe(party);
    expect(party.players.get('c')).toMatchObject({ connected: true, away: false, quit: false });
    expect(party.status).toBe('in_progress');
  });

  it('back on their own turn, they get a fresh full turn window', () => {
    configureTiming({ turnTimeoutMs: 60_000 });
    const party = startedParty(['a', 'b', 'c']);
    const onTurn = currentTurn(party);
    goAway(party, onTurn);
    expect(turnEndsAt(party)).toBe(Date.now() + AWAY_TURN_DELAY_MS);

    ping(party, onTurn);
    expect(turnEndsAt(party)).toBe(Date.now() + 60_000);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calls).toEqual([]);
  });

  it('disconnects alone never end the game by default (no last one standing)', () => {
    const party = startedParty(['a', 'b']);
    goAway(party, 'b');
    expect(party.status).toBe('in_progress');
    expect(party.winnerUserIds).toEqual([]);
    expect(party.turnOrder).toContain('b');
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
  });
});

describe('host away', () => {
  it('hands the host role to a connected player; the old host stays in the game as away', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    goAway(party, 'a');
    expect(party.adminUserId).toBe('b');
    expect(party.players.get('a')).toMatchObject({ away: true, quit: false });
    expect(party.turnOrder).toContain('a');
    expect(gameEngine.toPublicState(party, 'c').adminUserId).toBe('b');

    // Coming back doesn't take the role back.
    ping(party, 'a');
    expect(party.adminUserId).toBe('b');
  });

  it('with nobody connected the role stays put, then moves to whoever reconnects first', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c']) gameEngine.handleDisconnect(party.roomCode, id, () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect([...party.players.values()].every((p) => p.away)).toBe(true);
    expect(party.adminUserId).toBe('a');

    ping(party, 'c');
    expect(party.adminUserId).toBe('c');
  });
});

describe('quit and kick still work as before', () => {
  it('kicking an away player is a quit: loss recorded, out of the turn order, not away any more', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    goAway(party, 'c');
    gameEngine.kickPlayer(party.roomCode, 'a', 'c');

    expect(party.players.get('c')).toMatchObject({ quit: true, away: false });
    expect(party.turnOrder).not.toContain('c');
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'c', 'kicked');
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('c', expect.objectContaining({ won: false }));
    expect(party.status).toBe('in_progress');

    // A kick that leaves one player still makes them the winner.
    gameEngine.kickPlayer(party.roomCode, 'a', 'b');
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['a']);
  });

  it('a quit that leaves only an away player makes them the winner', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b']);
    goAway(party, 'b');
    gameEngine.quitGame(party.roomCode, 'a');
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['b']);
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('b', expect.objectContaining({ won: true }));
  });
});

describe('a seat that quit or was kicked mid-game cannot join again until the game ends', () => {
  it('a kicked player is refused by joinParty with a clear error, and stays out of the game', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.kickPlayer(party.roomCode, 'a', 'c');

    expect(() => gameEngine.joinParty(party.roomCode, 'c', 'C', 'player')).toThrow(QUIT_REJOIN_ERROR);
    expect(party.players.get('c')).toMatchObject({ quit: true });
    expect(party.turnOrder).not.toContain('c');
  });

  it('a voluntary quitter is refused the same way', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'b');

    expect(() => gameEngine.joinParty(party.roomCode, 'b', 'B', 'player')).toThrow(QUIT_REJOIN_ERROR);
    expect(party.players.get('b')).toMatchObject({ quit: true });
  });

  it('a kicked player may join again once the host ends the game back to setup', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.kickPlayer(party.roomCode, 'a', 'c');
    ping(party, 'a', 'b');
    gameEngine.endGame(party.roomCode, 'a');

    gameEngine.joinParty(party.roomCode, 'c', 'C', 'player');
    expect(party.players.get('c')).toMatchObject({ quit: false, connected: true, ready: false });
  });

  it('a quitter may come back to a finished game (results screen) and into its restart', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c'], { c: LOSER });
    gameEngine.quitGame(party.roomCode, 'c');
    gameEngine.kickPlayer(party.roomCode, 'a', 'b');
    expect(party.status).toBe('finished');

    expect(() => gameEngine.joinParty(party.roomCode, 'c', 'C', 'player')).not.toThrow();
  });

  it('players still in the game rejoin freely (reconnect after a drop)', () => {
    configureTiming({ turnTimeoutMs: NEVER_MS });
    const party = startedParty(['a', 'b', 'c']);
    goAway(party, 'b');
    gameEngine.joinParty(party.roomCode, 'b', 'B', 'player');
    expect(party.players.get('b')).toMatchObject({ away: false, connected: true, quit: false });
  });
});

describe('abandoned game', () => {
  it('pauses while nobody is connected, then closes after the timeout with no history', () => {
    const party = startedParty(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c']) gameEngine.handleDisconnect(party.roomCode, id, () => {});
    expect(turnEndsAt(party)).toBeNull();

    vi.advanceTimersByTime(ABANDONED_GAME_MS - 1);
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(party.status).toBe('in_progress');
    expect(party.calls).toEqual([]); // paused: no auto-calls with nobody watching
    expect(closed).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
  });

  it('a reconnect before the timeout cancels it and the game resumes', () => {
    const party = startedParty(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c']) gameEngine.handleDisconnect(party.roomCode, id, () => {});
    vi.advanceTimersByTime(ABANDONED_GAME_MS - 60_000);

    ping(party, 'b');
    expect(turnEndsAt(party)).not.toBeNull();
    vi.advanceTimersByTime(2 * 60_000);
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(closed).not.toHaveBeenCalled();
    expect(party.calls.length).toBeGreaterThan(0);
  });

  it('starts counting again from zero when everyone drops a second time', () => {
    const party = startedParty(['a', 'b']);
    for (const id of ['a', 'b']) gameEngine.handleDisconnect(party.roomCode, id, () => {});
    vi.advanceTimersByTime(ABANDONED_GAME_MS - 1_000);
    ping(party, 'a');
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    vi.advanceTimersByTime(ABANDONED_GAME_MS - 1);
    expect(partyStore.get(party.roomCode)).toBe(party);
    vi.advanceTimersByTime(1);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });
});

describe('call log', () => {
  it('records every call in order: manual ones auto:false, timed-out ones auto:true', () => {
    const party = startedParty(['a', 'b', 'c']);
    const [first, second] = party.turnOrder;
    gameEngine.callNumber(party.roomCode, first, 9);
    expect(party.calls).toEqual([{ number: 9, byUserId: first, auto: false, at: Date.now() }]);

    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS);
    expect(party.calls).toHaveLength(2);
    expect(party.calls[1]).toMatchObject({ byUserId: second, auto: true, at: Date.now() });
    expect(party.calls.map((c) => c.number)).toEqual(party.calledNumbers);

    const pub = gameEngine.toPublicState(party, 'a');
    expect(pub.calls).toEqual(party.calls);
    pub.calls[0].number = 99;
    expect(party.calls[0].number).toBe(9); // the public copy can't touch server state
  });
});

describe('timing defaults', () => {
  it('away auto-call after 1.5s, abandoned game after 5 minutes', () => {
    expect(AWAY_TURN_DELAY_MS).toBe(1_500);
    expect(ABANDONED_GAME_MS).toBe(5 * 60_000);
    expect(DEFAULT_TIMING.awayTurnDelayMs).toBe(1_500);
    expect(DEFAULT_TIMING.abandonedGameMs).toBe(300_000);
  });
});
