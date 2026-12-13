import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { AWAY_TURN_DELAY_MS, DEFAULT_TIMING, DISCONNECT_GRACE_MS, GameError, configureTiming, MAX_PLAYERS, MIN_PLAYERS, TURN_GRACE_MS, TURN_TIMEOUT_MS, gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { PartyState } from '../types';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/**
 * 22..25 sit on the main diagonal (cells 0, 6, 12, 18) so with 1..21 called it
 * has at most 2 lines (row 4, col 4), while IDENTITY first reaches 5 on call 21.
 */
const LOSER = (() => {
  const layout: number[] = [];
  const high = new Map([[0, 22], [6, 23], [12, 24], [18, 25]]);
  let next = 1;
  for (let i = 0; i < 25; i++) layout.push(high.get(i) ?? next++);
  return layout;
})();

function setupParty(userIds: string[], maxPlayers?: number): PartyState {
  const [admin, ...others] = userIds;
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin', maxPlayers);
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  return party;
}

function readyAll(party: PartyState, layouts: Record<string, number[]> = {}) {
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, layouts[id] ?? IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
}

function startedParty(userIds: string[], layouts: Record<string, number[]> = {}): PartyState {
  const party = setupParty(userIds);
  readyAll(party, layouts);
  gameEngine.startGame(party.roomCode, userIds[0]);
  return party;
}

const currentTurn = (party: PartyState) => party.turnOrder[party.currentTurnIndex];

function callAsCurrent(party: PartyState, n: number) {
  return gameEngine.callNumber(party.roomCode, currentTurn(party), n);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(userStore.recordGame).mockClear();
});

afterEach(() => {
  for (const party of partyStore.all()) {
    gameEngine.clearTurnTimer(party.roomCode);
    gameEngine.clearAbandonTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    partyStore.remove(party.roomCode);
  }
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('create / join', () => {
  it('creates a setup party with the admin as first player', () => {
    const party = gameEngine.createParty('a', 'A', 'admin');
    expect(party.status).toBe('setup');
    expect(party.adminUserId).toBe('a');
    expect(party.maxPlayers).toBe(MAX_PLAYERS);
    expect([...party.players.keys()]).toEqual(['a']);
    expect(partyStore.get(party.roomCode.toLowerCase())).toBe(party);
  });

  it('clamps maxPlayers into MIN..MAX', () => {
    expect(gameEngine.createParty('a', 'A', 'admin', 1).maxPlayers).toBe(MIN_PLAYERS);
    expect(gameEngine.createParty('b', 'B', 'admin', 99).maxPlayers).toBe(MAX_PLAYERS);
    expect(gameEngine.createParty('c', 'C', 'admin', 4).maxPlayers).toBe(4);
  });

  it('rejects unknown room', () => {
    expect(() => gameEngine.joinParty('ZZZZ', 'b', 'B', 'player')).toThrow('Room not found or not joinable.');
  });

  it('rejects joining a full room', () => {
    const party = setupParty(['a', 'b'], 2);
    expect(() => gameEngine.joinParty(party.roomCode, 'c', 'C', 'player')).toThrow('Room not found or not joinable.');
  });

  it('rejects new players once started but lets existing ones rejoin', () => {
    const party = startedParty(['a', 'b']);
    expect(() => gameEngine.joinParty(party.roomCode, 'c', 'C', 'player')).toThrow('Room not found or not joinable.');
    party.players.get('b')!.connected = false;
    gameEngine.joinParty(party.roomCode, 'b', 'B', 'player');
    expect(party.players.get('b')!.connected).toBe(true);
  });
});

describe('layout / ready', () => {
  it('accepts a full valid layout', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.setLayout(party.roomCode, 'b', IDENTITY);
    expect(party.players.get('b')!.layout).toEqual(IDENTITY);
  });

  it('rejects duplicate or incomplete layouts', () => {
    const party = setupParty(['a', 'b']);
    const dup = [...IDENTITY];
    dup[1] = 1;
    expect(() => gameEngine.setLayout(party.roomCode, 'b', dup)).toThrow(GameError);
    const partial = [...IDENTITY.slice(0, 24), null];
    expect(() => gameEngine.setLayout(party.roomCode, 'b', partial)).toThrow(GameError);
  });

  it('cannot ready with an empty board', () => {
    const party = setupParty(['a', 'b']);
    expect(() => gameEngine.setReady(party.roomCode, 'b')).toThrow('Fill every cell before marking ready.');
  });

  it('ready / unready toggles', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.setLayout(party.roomCode, 'b', IDENTITY);
    gameEngine.setReady(party.roomCode, 'b');
    expect(party.players.get('b')!.ready).toBe(true);
    gameEngine.unsetReady(party.roomCode, 'b');
    expect(party.players.get('b')!.ready).toBe(false);
  });

  it('randomize refuses while ready', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.randomizeLayout(party.roomCode, 'b');
    gameEngine.setReady(party.roomCode, 'b');
    expect(() => gameEngine.randomizeLayout(party.roomCode, 'b')).toThrow('Un-ready before reshuffling.');
  });

  it('board is locked after start', () => {
    const party = startedParty(['a', 'b']);
    expect(() => gameEngine.setLayout(party.roomCode, 'b', IDENTITY)).toThrow('Board is locked once the game has started.');
    expect(() => gameEngine.unsetReady(party.roomCode, 'b')).toThrow('The game has already started.');
  });
});

describe('startGame', () => {
  it('only the admin can start', () => {
    const party = setupParty(['a', 'b']);
    readyAll(party);
    expect(() => gameEngine.startGame(party.roomCode, 'b')).toThrow('Only the admin can start the game.');
  });

  it('needs MIN_PLAYERS', () => {
    const party = setupParty(['a']);
    readyAll(party);
    expect(() => gameEngine.startGame(party.roomCode, 'a')).toThrow(`Need at least ${MIN_PLAYERS} players.`);
  });

  it('needs everyone ready', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.setLayout(party.roomCode, 'a', IDENTITY);
    gameEngine.setReady(party.roomCode, 'a');
    expect(() => gameEngine.startGame(party.roomCode, 'a')).toThrow('All players must be ready first.');
  });

  it('starts with a turn order of all players', () => {
    const party = startedParty(['a', 'b', 'c']);
    expect(party.status).toBe('in_progress');
    expect([...party.turnOrder].sort()).toEqual(['a', 'b', 'c']);
    expect(party.currentTurnIndex).toBe(0);
  });
});

describe('callNumber', () => {
  it('rotates turns round-robin', () => {
    const party = startedParty(['a', 'b', 'c']);
    const order = [...party.turnOrder];
    for (let i = 0; i < 6; i++) {
      expect(currentTurn(party)).toBe(order[i % 3]);
      callAsCurrent(party, i + 1);
    }
  });

  it('rejects calls out of turn', () => {
    const party = startedParty(['a', 'b']);
    const other = party.turnOrder[1];
    expect(() => gameEngine.callNumber(party.roomCode, other, 1)).toThrow('Not your turn.');
  });

  it('rejects already-called numbers', () => {
    const party = startedParty(['a', 'b']);
    callAsCurrent(party, 7);
    expect(() => callAsCurrent(party, 7)).toThrow('That number was already called.');
  });

  it('rejects out-of-range numbers', () => {
    const party = startedParty(['a', 'b']);
    expect(() => callAsCurrent(party, 0)).toThrow('Number out of range.');
    expect(() => callAsCurrent(party, 26)).toThrow('Number out of range.');
  });

  it('rejects calls when not in progress', () => {
    const party = setupParty(['a', 'b']);
    expect(() => gameEngine.callNumber(party.roomCode, 'a', 1)).toThrow('Game is not in progress.');
  });

  it('declares a single winner at 5 lines and records history', () => {
    const party = startedParty(['a', 'b'], { a: IDENTITY, b: LOSER });
    for (let n = 1; n <= 21; n++) callAsCurrent(party, n);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['a']);
    expect(party.players.get('a')!.linesCompleted).toBeGreaterThanOrEqual(5);
    expect(party.players.get('b')!.linesCompleted).toBeLessThan(5);
    expect(userStore.recordGame).toHaveBeenCalledTimes(2);
  });

  it('records co-winners when one call completes 5 lines for several players', () => {
    const party = startedParty(['a', 'b', 'c'], { a: IDENTITY, b: IDENTITY, c: LOSER });
    for (let n = 1; n <= 21; n++) callAsCurrent(party, n);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual(['a', 'b']);
  });
});

describe('quit / kick', () => {
  it('quit before the current index shifts the index back', () => {
    const party = startedParty(['a', 'b', 'c']);
    callAsCurrent(party, 1); // index 1
    const [first, second] = party.turnOrder;
    gameEngine.quitGame(party.roomCode, first);
    expect(party.turnOrder).not.toContain(first);
    expect(currentTurn(party)).toBe(second);
    expect(party.players.get(first)!.quit).toBe(true);
    expect(userStore.recordGame).toHaveBeenCalledWith(first, expect.objectContaining({ won: false }));
  });

  it('quit of the current player passes the turn to the next', () => {
    const party = startedParty(['a', 'b', 'c']);
    const [first, second] = party.turnOrder;
    gameEngine.quitGame(party.roomCode, first);
    expect(currentTurn(party)).toBe(second);
  });

  it('quit of the last-in-order current player wraps to index 0', () => {
    const party = startedParty(['a', 'b', 'c']);
    callAsCurrent(party, 1);
    callAsCurrent(party, 2); // index 2
    const [first, , third] = party.turnOrder;
    gameEngine.quitGame(party.roomCode, third);
    expect(currentTurn(party)).toBe(first);
  });

  it('the last remaining player wins', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.quitGame(party.roomCode, 'b');
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['a']);
  });

  it('cannot quit twice', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'b');
    expect(() => gameEngine.quitGame(party.roomCode, 'b')).toThrow('You already quit this game.');
  });

  it('kick in setup removes the player', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.kickPlayer(party.roomCode, 'a', 'b');
    expect(party.players.has('b')).toBe(false);
  });

  it('kick in progress acts like quit', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.kickPlayer(party.roomCode, 'a', 'c');
    expect(party.players.get('c')!.quit).toBe(true);
    expect(party.turnOrder).not.toContain('c');
  });

  it('only the host can kick, never themselves', () => {
    const party = setupParty(['a', 'b']);
    expect(() => gameEngine.kickPlayer(party.roomCode, 'b', 'a')).toThrow('Only the host can remove players.');
    expect(() => gameEngine.kickPlayer(party.roomCode, 'a', 'a')).toThrow('You cannot kick yourself.');
  });
});

describe('timers', () => {
  it('turn timeout auto-calls for the current player and advances', () => {
    const party = startedParty(['a', 'b']);
    const [first, second] = party.turnOrder;
    const listener = vi.fn();
    gameEngine.onStateChange(listener);
    // The shown deadline plus the grace for a tap still in flight.
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS - 1);
    expect(party.calledNumbers).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(party.calledNumbers).toHaveLength(1);
    expect(currentTurn(party)).toBe(second);
    expect(party.players.get(first)!.quit).toBe(false);
    expect(listener).toHaveBeenCalledWith(party);
  });

  it('disconnect grace: marks the player away (not quit), then auto-calls their turn after the short delay', () => {
    const party = startedParty(['a', 'b', 'c']);
    const [first, second, third] = party.turnOrder;
    const onResolved = vi.fn();
    vi.advanceTimersByTime(5_000);
    gameEngine.handleDisconnect(party.roomCode, second, onResolved);
    expect(party.players.get(second)!.connected).toBe(false);
    vi.advanceTimersByTime(5_000);
    gameEngine.callNumber(party.roomCode, first, 1); // now second's turn; turn timer would fire at t=40s
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 5_000); // grace fires at t=35s
    expect(party.players.get(second)!.away).toBe(true);
    expect(party.players.get(second)!.quit).toBe(false);
    expect(party.turnOrder).toEqual([first, second, third]);
    expect(party.calledNumbers).toHaveLength(1);
    expect(onResolved).toHaveBeenCalledWith(party);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calledNumbers).toHaveLength(2);
    expect(party.calls[1]).toMatchObject({ byUserId: second, auto: true });
    expect(currentTurn(party)).toBe(third);
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('disconnect grace is cancelled by rejoining', () => {
    const party = startedParty(['a', 'b', 'c']);
    const onResolved = vi.fn();
    gameEngine.handleDisconnect(party.roomCode, 'c', onResolved);
    gameEngine.joinParty(party.roomCode, 'c', 'C', 'player');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('c')!.quit).toBe(false);
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('disconnect in setup drops the player after grace', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.has('b')).toBe(false);
  });

  it('owner disconnect in setup hands the host role to the next player after grace', () => {
    const party = setupParty(['a', 'b', 'c']);
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(party.players.has('a')).toBe(false);
    expect(party.adminUserId).toBe('b');
  });
});

describe('restartGame', () => {
  it('resets a finished game to setup', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.quitGame(party.roomCode, 'b');
    expect(() => gameEngine.restartGame(party.roomCode, 'b')).toThrow('Only the admin can start a new game.');
    gameEngine.restartGame(party.roomCode, 'a');
    expect(party.status).toBe('setup');
    expect(party.calledNumbers).toEqual([]);
    expect(party.winnerUserIds).toEqual([]);
    expect(party.players.get('a')!.ready).toBe(false);
    expect(party.players.get('a')!.layout.every((n) => n === null)).toBe(true);
  });

  it('refuses while not finished', () => {
    const party = startedParty(['a', 'b']);
    expect(() => gameEngine.restartGame(party.roomCode, 'a')).toThrow('Game is not finished yet.');
  });
});

describe('bug 1: callNumber input validation', () => {
  it('rejects a numeric string (would bypass duplicate check)', () => {
    const party = startedParty(['a', 'b']);
    callAsCurrent(party, 5);
    expect(() => callAsCurrent(party, '5' as unknown as number)).toThrow(GameError);
    expect(party.calledNumbers).toEqual([5]);
  });

  it('rejects non-integers without burning the turn', () => {
    const party = startedParty(['a', 'b']);
    const before = currentTurn(party);
    for (const bad of [1.5, NaN, Infinity, null, undefined, {}]) {
      expect(() => callAsCurrent(party, bad as unknown as number)).toThrow(GameError);
    }
    expect(party.calledNumbers).toEqual([]);
    expect(currentTurn(party)).toBe(before);
  });
});

describe('bug 2: setLayout / setReady validation', () => {
  const bad: [string, unknown][] = [
    ['non-array', 'x'.repeat(25)],
    ['too long', [...IDENTITY, 26]],
    ['strings', IDENTITY.map(String)],
    ['out of range', [...IDENTITY.slice(0, 24), 26]],
    ['zero', [0, ...IDENTITY.slice(1)]],
    ['fraction', [1.5, ...IDENTITY.slice(1)]],
  ];
  for (const [name, layout] of bad) {
    it(`rejects ${name}`, () => {
      const party = setupParty(['a', 'b']);
      expect(() => gameEngine.setLayout(party.roomCode, 'b', layout as number[])).toThrow(GameError);
      expect(party.players.get('b')!.layout.every((n) => n === null)).toBe(true);
    });
  }

  it('rejects a layout change while ready', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.setLayout(party.roomCode, 'b', IDENTITY);
    gameEngine.setReady(party.roomCode, 'b');
    expect(() => gameEngine.setLayout(party.roomCode, 'b', LOSER)).toThrow(GameError);
    expect(party.players.get('b')!.layout).toEqual(IDENTITY);
  });

  it('setReady only during setup', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.quitGame(party.roomCode, 'b'); // finished
    expect(() => gameEngine.setReady(party.roomCode, 'a')).toThrow(GameError);
  });
});

describe('bug 3: createParty maxPlayers sanitising', () => {
  it('falls back to MAX_PLAYERS for NaN / non-integer input', () => {
    expect(gameEngine.createParty('a', 'A', 'admin', 'lots' as unknown as number).maxPlayers).toBe(MAX_PLAYERS);
    expect(gameEngine.createParty('b', 'B', 'admin', NaN).maxPlayers).toBe(MAX_PLAYERS);
    expect(gameEngine.createParty('c', 'C', 'admin', 3.5).maxPlayers).toBe(MAX_PLAYERS);
  });
});

describe('bug 4: restart drops quit / disconnected players', () => {
  it('keeps host and connected players, drops quit and disconnected ones', () => {
    const party = startedParty(['a', 'b', 'c', 'd']);
    gameEngine.quitGame(party.roomCode, 'b');
    party.players.get('c')!.connected = false;
    gameEngine.quitGame(party.roomCode, 'c');
    gameEngine.quitGame(party.roomCode, 'd'); // a wins
    party.players.get('a')!.connected = false; // host lingering disconnected still stays
    gameEngine.restartGame(party.roomCode, 'a');
    expect([...party.players.keys()]).toEqual(['a']);
  });

  it('a restarted room with remaining players can start again', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'c');
    gameEngine.kickPlayer(party.roomCode, 'a', 'b'); // a wins
    gameEngine.joinParty(party.roomCode, 'a', 'A', 'admin');
    gameEngine.restartGame(party.roomCode, 'a');
    gameEngine.joinParty(party.roomCode, 'e', 'E', 'player');
    readyAll(party);
    expect(() => gameEngine.startGame(party.roomCode, 'a')).not.toThrow();
  });
});

describe('anyone can host a party', () => {
  it('allows a plain player to create and host', () => {
    const party = gameEngine.createParty('p', 'P', 'player');
    expect(party.adminUserId).toBe('p');
    expect(party.players.has('p')).toBe(true);
  });

  it('allows admin and super_admin', () => {
    expect(() => gameEngine.createParty('a', 'A', 'admin')).not.toThrow();
    expect(() => gameEngine.createParty('s', 'S', 'super_admin')).not.toThrow();
  });
});

describe('bug 6: one live party per user', () => {
  it('cannot create a second party while live in one', () => {
    const party = setupParty(['a', 'b']);
    expect(() => gameEngine.createParty('a', 'A', 'admin')).toThrow(`You're already in room ${party.roomCode}.`);
    expect(partyStore.all()).toHaveLength(1);
  });

  it('cannot join a different room while live in one', () => {
    const p1 = setupParty(['a', 'b']);
    const p2 = setupParty(['x']);
    expect(() => gameEngine.joinParty(p2.roomCode, 'b', 'B', 'player')).toThrow(`You're already in room ${p1.roomCode}.`);
    expect(p2.players.has('b')).toBe(false);
  });

  it('rejoining the same room still works', () => {
    const party = startedParty(['a', 'b']);
    party.players.get('b')!.connected = false;
    expect(() => gameEngine.joinParty(party.roomCode, 'b', 'B', 'player')).not.toThrow();
  });

  it('quit or finished parties do not count', () => {
    const p1 = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(p1.roomCode, 'c');
    const p2 = setupParty(['x']);
    expect(() => gameEngine.joinParty(p2.roomCode, 'c', 'C', 'player')).not.toThrow();
    gameEngine.quitGame(p1.roomCode, 'b'); // finished
    expect(() => gameEngine.createParty('b', 'B', 'admin')).not.toThrow();
  });

  it('findLiveParty reports the live room', () => {
    const party = setupParty(['a', 'b']);
    expect(gameEngine.findLiveParty('b')?.roomCode).toBe(party.roomCode);
    expect(gameEngine.findLiveParty('nobody')).toBeUndefined();
  });
});

describe('presence: heartbeat without a room code', () => {
  it('refreshes lastSeen in the live party', () => {
    const party = startedParty(['a', 'b']);
    vi.advanceTimersByTime(5_000);
    gameEngine.heartbeat(undefined, 'b');
    expect(party.players.get('b')!.lastSeenAt).toBe(Date.now());
  });

  it('reverses a stale disconnect and cancels its grace timer', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    expect(gameEngine.heartbeat(undefined, 'b')).toBe(party);
    expect(party.players.get('b')!.connected).toBe(true);
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('b')!.quit).toBe(false);
  });

  it('is a no-op when the user has no live party', () => {
    expect(gameEngine.heartbeat(undefined, 'nobody')).toBeNull();
  });
});

describe('leaveParty', () => {
  it('removes a player during setup without recording a loss', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.leaveParty(party.roomCode, 'b');
    expect(party.players.has('b')).toBe(false);
    expect(gameEngine.findLiveParty('b')).toBeUndefined();
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('refuses during a game in progress (that is quit)', () => {
    const party = startedParty(['a', 'b']);
    expect(() => gameEngine.leaveParty(party.roomCode, 'b')).toThrow('Use Quit to leave a game in progress.');
  });

  it('cancels a pending disconnect grace timer', () => {
    const party = setupParty(['a', 'b']);
    const onResolved = vi.fn();
    gameEngine.handleDisconnect(party.roomCode, 'b', onResolved);
    gameEngine.leaveParty(party.roomCode, 'b');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('host leaving hands the host role to the earliest joined player', () => {
    const party = setupParty(['a', 'b', 'c']);
    gameEngine.leaveParty(party.roomCode, 'a');
    expect(party.adminUserId).toBe('b');
    expect(() => gameEngine.startGame(party.roomCode, 'b')).toThrow('All players must be ready first.');
  });

  it('prefers a connected player over a disconnected one', () => {
    const party = setupParty(['a', 'b', 'c']);
    party.players.get('b')!.connected = false;
    gameEngine.leaveParty(party.roomCode, 'a');
    expect(party.adminUserId).toBe('c');
  });

  it('the last player leaving closes the party', () => {
    const party = setupParty(['a']);
    const onClosed = vi.fn();
    gameEngine.onPartyClosed(onClosed);
    gameEngine.leaveParty(party.roomCode, 'a');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(onClosed).toHaveBeenCalledWith(party.roomCode, null);
  });

  it('a finished game can be left too, and the host role moves on', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'c');
    gameEngine.quitGame(party.roomCode, 'b'); // a wins, finished
    gameEngine.leaveParty(party.roomCode, 'a');
    expect(party.players.has('a')).toBe(false);
  });
});

describe('host migration', () => {
  it('host quitting a game in progress hands the host role on', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'a');
    expect(party.status).toBe('in_progress');
    expect(party.adminUserId).toBe('b');
  });

  it('host quitting a 2-player game makes the winner the host so Play again works', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.quitGame(party.roomCode, 'a');
    expect(party.status).toBe('finished');
    expect(party.adminUserId).toBe('b');
    expect(() => gameEngine.restartGame(party.roomCode, 'b')).not.toThrow();
  });

  it('host going away on disconnect grace in a game hands the host role on and stays in the game', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('a')!.quit).toBe(false);
    expect(party.players.get('a')!.away).toBe(true);
    expect(party.turnOrder).toContain('a');
    expect(party.adminUserId).toBe('b');
  });

  it('host disconnecting from a finished game hands the host role to a connected player', () => {
    const party = startedParty(['a', 'b', 'c'], { b: LOSER, c: LOSER });
    for (let n = 1; party.status === 'in_progress'; n++) callAsCurrent(party, n);
    expect(party.winnerUserIds).toEqual(['a']);
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.adminUserId).toBe('b');
    expect(() => gameEngine.restartGame(party.roomCode, 'b')).not.toThrow();
  });

  it('closes a finished party when its host leaves and nobody connected remains', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.quitGame(party.roomCode, 'b'); // a wins
    party.players.get('b')!.connected = false;
    const onClosed = vi.fn();
    gameEngine.onPartyClosed(onClosed);
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(onClosed).toHaveBeenCalledWith(party.roomCode, null);
  });

  it('keeps the host when they come back within grace', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'a', () => {});
    gameEngine.joinParty(party.roomCode, 'a', 'A', 'admin');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.adminUserId).toBe('a');
  });
});

describe('configurable timing', () => {
  afterEach(() => configureTiming(DEFAULT_TIMING));

  it('uses the configured disconnect grace', () => {
    configureTiming({ disconnectGraceMs: 100 });
    const party = setupParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    vi.advanceTimersByTime(100);
    expect(party.players.has('b')).toBe(false);
  });
});

describe('turnEndsAt in public state', () => {
  it('is null during setup', () => {
    const party = setupParty(['a', 'b']);
    expect(gameEngine.toPublicState(party, 'a').turnEndsAt).toBeNull();
  });

  it('is set to now + turn timeout when a turn starts and moves on each call', () => {
    vi.setSystemTime(1_000_000);
    const party = startedParty(['a', 'b']);
    expect(gameEngine.toPublicState(party, 'a').turnEndsAt).toBe(1_000_000 + TURN_TIMEOUT_MS);
    vi.advanceTimersByTime(4_000);
    callAsCurrent(party, 1);
    expect(gameEngine.toPublicState(party, 'b').turnEndsAt).toBe(1_004_000 + TURN_TIMEOUT_MS);
  });

  it('is reset for the next turn after a timeout auto-call', () => {
    vi.setSystemTime(2_000_000);
    const party = startedParty(['a', 'b']);
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS);
    expect(gameEngine.toPublicState(party, 'a').turnEndsAt).toBe(2_000_000 + 2 * TURN_TIMEOUT_MS + TURN_GRACE_MS);
  });

  it('is null once the game is finished', () => {
    const party = startedParty(['a', 'b'], { a: IDENTITY, b: LOSER });
    for (let n = 1; n <= 21; n++) callAsCurrent(party, n);
    expect(party.status).toBe('finished');
    expect(gameEngine.toPublicState(party, 'a').turnEndsAt).toBeNull();
  });
});
