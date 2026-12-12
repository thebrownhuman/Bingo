import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import {
  ABANDONED_GAME_MS,
  AWAY_TURN_DELAY_MS,
  DEFAULT_TIMING,
  DISCONNECT_GRACE_MS,
  FINISHED_PARTY_TTL_MS,
  HEARTBEAT_TIMEOUT_MS,
  JOIN_ERROR,
  TURN_GRACE_MS,
  TURN_TIMEOUT_MS,
  configureTiming,
  gameEngine,
} from './game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { PartyState } from '../types';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

function setupParty(userIds: string[]): PartyState {
  const [admin, ...others] = userIds;
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  return party;
}

function startedParty(userIds: string[]): PartyState {
  const party = setupParty(userIds);
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, userIds[0]);
  return party;
}

/** Two players; the non-host quits so the host wins and the party is finished. */
function finishedParty(userIds: string[]): PartyState {
  const party = startedParty(userIds);
  for (const id of userIds.slice(2)) gameEngine.quitGame(party.roomCode, id);
  gameEngine.quitGame(party.roomCode, userIds[1]);
  expect(party.status).toBe('finished');
  return party;
}

const currentTurn = (party: PartyState) => party.turnOrder[party.currentTurnIndex];

/** Everyone has the IDENTITY board, so one winning call finishes the game with nobody quit (all co-winners). */
function wonParty(userIds: string[]): PartyState {
  const party = startedParty(userIds);
  party.calledNumbers = Array.from({ length: 20 }, (_, i) => i + 1);
  gameEngine.callNumber(party.roomCode, currentTurn(party), 21);
  expect(party.status).toBe('finished');
  return party;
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

describe('P0 #1: non-string room codes', () => {
  it('partyStore.get and heartbeat ignore a number room code instead of throwing', () => {
    const party = setupParty(['a', 'b']);
    expect(partyStore.get(5)).toBeUndefined();
    expect(partyStore.get({})).toBeUndefined();
    expect(() => gameEngine.heartbeat(5, 'a')).not.toThrow();
    expect(() => gameEngine.heartbeat({ toUpperCase: 1 }, 'a')).not.toThrow();
    expect(() => partyStore.remove(5 as unknown as string)).not.toThrow();
    expect(partyStore.get(party.roomCode)).toBe(party);
  });

  it('joinParty with a non-string room code gives the generic join error', () => {
    expect(() => gameEngine.joinParty(5 as unknown as string, 'x', 'X', 'player')).toThrow(JOIN_ERROR);
  });
});

describe('P0 #3: startGame only from setup, callNumber rejects quit players', () => {
  it('rejects a second start mid-game and keeps the turn order', () => {
    const party = startedParty(['a', 'b', 'c']);
    const order = [...party.turnOrder];
    expect(() => gameEngine.startGame(party.roomCode, 'a')).toThrow('The game has already started.');
    expect(party.turnOrder).toEqual(order);
  });

  it('rejects start after a finish and does not revive quit players', () => {
    const party = finishedParty(['a', 'b', 'c']);
    expect(() => gameEngine.startGame(party.roomCode, 'a')).toThrow('The game has already started.');
    expect(party.status).toBe('finished');
    expect(party.players.get('b')!.quit).toBe(true);
  });

  it('callNumber rejects a quit player even if they are still on turn', () => {
    const party = startedParty(['a', 'b', 'c']);
    const up = currentTurn(party);
    party.players.get(up)!.quit = true; // simulate a stale turn order
    expect(() => gameEngine.callNumber(party.roomCode, up, 1)).toThrow('You are not in this game.');
    expect(() => gameEngine.callNumber(party.roomCode, 'stranger', 1)).toThrow('You are not in this game.');
    expect(party.calledNumbers).toEqual([]);
  });
});

describe('P0 #4: game history write failures never escape', () => {
  beforeEach(() => {
    vi.mocked(userStore.recordGame).mockImplementation(() => {
      throw new Error('EACCES');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('quitting still finishes the game', () => {
    const party = startedParty(['a', 'b']);
    expect(() => gameEngine.quitGame(party.roomCode, 'b')).not.toThrow();
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['a']);
  });

  it('a disconnect grace going away inside a timer does not throw, and the game goes on', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    expect(() => vi.advanceTimersByTime(DISCONNECT_GRACE_MS)).not.toThrow();
    expect(party.status).toBe('in_progress');
    expect(party.players.get('b')!.away).toBe(true);
  });

  it('an away auto-call that wins does not throw', () => {
    const party = startedParty(['a', 'b']);
    const away = party.turnOrder[1];
    gameEngine.handleDisconnect(party.roomCode, away, () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get(away)!.away).toBe(true);
    // Any number left wins for IDENTITY; put the away player on turn directly.
    party.calledNumbers = Array.from({ length: 24 }, (_, i) => i + 1).filter((n) => n !== 21);
    party.currentTurnIndex = party.turnOrder.indexOf(away);
    gameEngine.scheduleTurnTimer(party);
    expect(() => vi.advanceTimersByTime(AWAY_TURN_DELAY_MS)).not.toThrow();
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toContain(away);
  });

  it('a turn-timer auto call that wins does not throw', () => {
    const party = startedParty(['a', 'b']);
    // Everything but 21 and 25: either remaining number completes a 5th line for IDENTITY.
    party.calledNumbers = Array.from({ length: 24 }, (_, i) => i + 1).filter((n) => n !== 21);
    expect(() => vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS)).not.toThrow();
    expect(party.status).toBe('finished');
  });
});

describe('#7: moving on from a finished party', () => {
  it('the host creating a new party leaves the finished one and hands the host role on', () => {
    const old = wonParty(['a', 'b']);
    const fresh = gameEngine.createParty('a', 'A', 'admin');
    expect(fresh.roomCode).not.toBe(old.roomCode);
    expect(old.players.has('a')).toBe(false);
    expect(old.adminUserId).toBe('b');
  });

  it('the last player joining elsewhere closes the finished party', () => {
    const old = wonParty(['a', 'b']);
    const other = setupParty(['z']);
    gameEngine.createParty('a', 'A', 'admin');
    gameEngine.joinParty(other.roomCode, 'b', 'B', 'player');
    expect(partyStore.get(old.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a failed join leaves the finished party untouched', () => {
    const old = finishedParty(['a', 'b']);
    expect(() => gameEngine.joinParty('ZZZZ', 'b', 'B', 'player')).toThrow(JOIN_ERROR);
    expect(old.players.has('b')).toBe(true);
  });

  it('a player who quit a game in progress can join another room', () => {
    const party = startedParty(['a', 'b', 'c']);
    gameEngine.quitGame(party.roomCode, 'c');
    const other = setupParty(['z']);
    expect(() => gameEngine.joinParty(other.roomCode, 'c', 'C', 'player')).not.toThrow();
  });
});

describe('#8: removal notifications', () => {
  it('kick during setup and during a game', () => {
    const setup = setupParty(['a', 'b']);
    gameEngine.kickPlayer(setup.roomCode, 'a', 'b');
    expect(removed).toHaveBeenLastCalledWith(setup.roomCode, 'b', 'kicked');
    gameEngine.closeParty(setup);

    const game = startedParty(['h', 'x', 'y']);
    gameEngine.kickPlayer(game.roomCode, 'h', 'x');
    expect(removed).toHaveBeenLastCalledWith(game.roomCode, 'x', 'kicked');
  });

  it('setup disconnect timeout', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'b', 'timeout');
  });

  it('restart drop', () => {
    const party = finishedParty(['a', 'b', 'c']);
    gameEngine.restartGame(party.roomCode, 'a');
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'b', 'restart');
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'c', 'restart');
  });
});

describe('#9: both players of a 2-player game dropping', () => {
  it('keeps the game (host stays, away) until the abandon timer closes it once, with no history', () => {
    const party = startedParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    vi.advanceTimersByTime(1_000);
    // Freeze b's grace so only a's fires: a goes away, nobody connected can take over as host.
    gameEngine.clearDisconnectTimer(party.roomCode, 'b');
    const onResolved = vi.fn();
    gameEngine.handleDisconnect(party.roomCode, 'a', onResolved); // nobody connected from here
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(party.status).toBe('in_progress');
    expect(party.players.get('a')!.away).toBe(true);
    expect(party.adminUserId).toBe('a');
    expect(onResolved).toHaveBeenCalledWith(party);
    vi.advanceTimersByTime(ABANDONED_GAME_MS - DISCONNECT_GRACE_MS);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('closeParty is idempotent', () => {
    const party = setupParty(['a']);
    gameEngine.closeParty(party);
    gameEngine.closeParty(party);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('#10: quits only reset the turn timer when the turn changes', () => {
  it('someone else quitting does not give the current player a fresh window', () => {
    const party = startedParty(['a', 'b', 'c']);
    const up = currentTurn(party);
    const notUp = party.turnOrder.find((id) => id !== up && id !== 'a')!;
    const deadline = gameEngine.toPublicState(party, 'a').turnEndsAt;
    vi.advanceTimersByTime(TURN_TIMEOUT_MS - 1_000);
    gameEngine.quitGame(party.roomCode, notUp);
    expect(gameEngine.toPublicState(party, 'a').turnEndsAt).toBe(deadline);
    vi.advanceTimersByTime(1_000 + TURN_GRACE_MS);
    expect(party.calledNumbers).toHaveLength(1);
  });

  it('the current player quitting gives the next player a fresh window', () => {
    const party = startedParty(['a', 'b', 'c']);
    vi.advanceTimersByTime(TURN_TIMEOUT_MS - 1_000);
    gameEngine.quitGame(party.roomCode, currentTurn(party));
    vi.advanceTimersByTime(1_000 + TURN_GRACE_MS);
    expect(party.calledNumbers).toHaveLength(0);
    vi.advanceTimersByTime(TURN_TIMEOUT_MS - 1_000);
    expect(party.calledNumbers).toHaveLength(1);
  });
});

describe('#11: restart treats stale players as disconnected', () => {
  it('drops a player whose heartbeat went stale even though still flagged connected', () => {
    const party = wonParty(['a', 'b', 'c']);
    party.players.get('b')!.lastSeenAt = Date.now() - HEARTBEAT_TIMEOUT_MS - 1;
    expect(party.players.get('b')!.connected).toBe(true);
    gameEngine.restartGame(party.roomCode, 'a');
    expect([...party.players.keys()]).toEqual(['a', 'c']);
    expect(removed).toHaveBeenCalledWith(party.roomCode, 'b', 'restart');
  });

  it('room-less heartbeats keep finished-party players fresh, so restart keeps them', () => {
    const party = wonParty(['a', 'b']);
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS * 2);
    gameEngine.heartbeat(undefined, 'b');
    gameEngine.restartGame(party.roomCode, 'a');
    expect([...party.players.keys()]).toEqual(['a', 'b']);
  });
});

describe('#13: finished-party TTL sweep', () => {
  it('closes a finished party only once it has been idle past the TTL', () => {
    configureTiming({ finishedPartyTtlMs: 1_000 });
    const party = finishedParty(['a', 'b']);
    const live = setupParty(['z']);
    vi.advanceTimersByTime(1_000);
    expect(gameEngine.sweepFinishedParties()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(gameEngine.sweepFinishedParties()).toBe(1);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(partyStore.get(live.roomCode)).toBe(live);
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
  });

  it('defaults to 10 minutes and a restart clears the clock', () => {
    expect(DEFAULT_TIMING.finishedPartyTtlMs).toBe(FINISHED_PARTY_TTL_MS);
    expect(FINISHED_PARTY_TTL_MS).toBe(600_000);
    const party = finishedParty(['a', 'b']);
    gameEngine.restartGame(party.roomCode, 'a');
    vi.advanceTimersByTime(FINISHED_PARTY_TTL_MS + 1);
    expect(gameEngine.sweepFinishedParties()).toBe(0);
    expect(party.finishedAt).toBeNull();
  });
});

describe('#14: setup kick clears the disconnect timer', () => {
  it('a kicked player who rejoins is not dropped by the old grace timer', () => {
    const party = setupParty(['a', 'b']);
    gameEngine.handleDisconnect(party.roomCode, 'b', () => {});
    gameEngine.kickPlayer(party.roomCode, 'a', 'b');
    gameEngine.joinParty(party.roomCode, 'b', 'B', 'player');
    party.players.get('b')!.connected = false; // even if they drop again without a new timer
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.has('b')).toBe(true);
  });
});

describe('#15: serverNow', () => {
  it('public state carries the server clock', () => {
    vi.setSystemTime(1_700_000_000_000);
    const party = startedParty(['a', 'b']);
    const state = gameEngine.toPublicState(party, 'a');
    expect(state.serverNow).toBe(1_700_000_000_000);
    expect(state.turnEndsAt).toBe(1_700_000_000_000 + TURN_TIMEOUT_MS);
  });
});
