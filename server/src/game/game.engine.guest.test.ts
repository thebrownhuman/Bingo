import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, DISCONNECT_GRACE_MS, JOIN_ERROR, QUIT_REJOIN_ERROR, configureTiming, gameEngine } from './game.engine';
import { GUEST_CREATE_ERROR, GUEST_NAME_TAKEN_ERROR, newGuestId } from '../guest/guest.identity';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { PartyState } from '../types';

/**
 * Guest seats: a guest sits in one room like any player (seat cap, kicks,
 * away, co-winners) but is never host, never creates a room and never has a
 * game written to the user store.
 */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

const closed = vi.fn();
const removed = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(userStore.recordGame).mockReset();
  closed.mockReset();
  removed.mockReset();
  gameEngine.onPartyClosed(closed);
  gameEngine.onPlayerRemoved(removed);
  gameEngine.onStateChange(() => {});
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

function hostParty(hostId = 'host'): PartyState {
  return gameEngine.createParty(hostId, hostId.toUpperCase(), 'admin');
}

function addGuest(party: PartyState, name: string): string {
  const id = newGuestId();
  gameEngine.joinParty(party.roomCode, id, name, 'player', { guest: true });
  return id;
}

function start(party: PartyState): void {
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, party.adminUserId);
}

describe('guest seats', () => {
  it('a guest joins with a guest flag that shows in the public state', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    const players = gameEngine.toPublicState(party, guestId).players;
    expect(players.find((p) => p.userId === guestId)!.guest).toBe(true);
    expect(players.find((p) => p.userId === 'host')!.guest).toBe(false);
  });

  it('a guest-shaped id is a guest seat even without the option', () => {
    const party = hostParty();
    const id = newGuestId();
    gameEngine.joinParty(party.roomCode, id, 'Visitor', 'player');
    expect(party.players.get(id)!.guest).toBe(true);
  });

  it('a guest cannot create a room', () => {
    expect(() => gameEngine.createParty(newGuestId(), 'Visitor', 'player')).toThrow(GUEST_CREATE_ERROR);
    expect(partyStore.all()).toHaveLength(0);
  });

  it("a guest can't take another guest's name (case and spacing ignored); an account's name gets \"(guest)\"", () => {
    const party = hostParty('alice');
    // A pass under an account's name (minting refuses that, so the account came in since) is told apart, not refused.
    const late = newGuestId();
    gameEngine.joinParty(party.roomCode, late, 'alice', 'player', { guest: true });
    expect(party.players.get(late)!.displayName).toBe('alice (guest)');
    addGuest(party, 'Big  Bob');
    expect(() => gameEngine.joinParty(party.roomCode, newGuestId(), 'big bob', 'player', { guest: true })).toThrow(GUEST_NAME_TAKEN_ERROR);
  });

  it('guests count toward the seat cap', () => {
    const party = gameEngine.createParty('host', 'HOST', 'admin', 3);
    addGuest(party, 'Guest One');
    addGuest(party, 'Guest Two');
    expect(() => gameEngine.joinParty(party.roomCode, 'late', 'LATE', 'player')).toThrow(JOIN_ERROR);
    expect(() => addGuest(party, 'Guest Three')).toThrow(JOIN_ERROR);
  });

  it('a guest cannot start the game (only the host can)', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    for (const id of party.players.keys()) {
      gameEngine.setLayout(party.roomCode, id, IDENTITY);
      gameEngine.setReady(party.roomCode, id);
    }
    expect(() => gameEngine.startGame(party.roomCode, guestId)).toThrow();
    expect(party.status).toBe('setup');
  });
});

describe('the host is always an account', () => {
  it('when the host leaves in setup, the role skips guests and goes to the next account', () => {
    const party = hostParty();
    addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(party.adminUserId).toBe('bob');
  });

  it('when the host leaves a room of only guests, the room closes', () => {
    const party = hostParty();
    addGuest(party, 'Guest One');
    addGuest(party, 'Guest Two');
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
  });

  it('when the host quits mid-game and only guests are left, the game plays on host-less', () => {
    const party = hostParty();
    addGuest(party, 'Guest One');
    addGuest(party, 'Guest Two');
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(closed).not.toHaveBeenCalled();
    expect(party.status).toBe('in_progress');
    expect(party.hostLeft).toBe(true);
    expect(party.adminUserId).toBe('');
    // Only the quitting host's loss is recorded; guests never are.
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledWith('host', expect.objectContaining({ won: false }));
  });

  it('when the host quits mid-game, the role skips guests for the next account', () => {
    const party = hostParty();
    addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    gameEngine.joinParty(party.roomCode, 'carol', 'CAROL', 'player');
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(party.status).toBe('in_progress');
    expect(party.adminUserId).toBe('bob');
  });

  it('an away host mid-game hands the role to a connected account, never to a guest', () => {
    configureTiming({ heartbeatTimeoutMs: 60 * 60_000 });
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    start(party);
    gameEngine.handleDisconnect(party.roomCode, 'host', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('host')!.away).toBe(true);
    expect(party.adminUserId).toBe('bob');
    expect(party.adminUserId).not.toBe(guestId);
  });

  it('an away host with only guests connected keeps the role', () => {
    configureTiming({ heartbeatTimeoutMs: 60 * 60_000 });
    const party = hostParty();
    addGuest(party, 'Guest One');
    addGuest(party, 'Guest Two');
    start(party);
    gameEngine.handleDisconnect(party.roomCode, 'host', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('host')!.away).toBe(true);
    expect(party.adminUserId).toBe('host');
    expect(party.status).toBe('in_progress');
  });
});

describe('guests play by the same rules', () => {
  it('a guest wins (co-winner with the host) and nothing is written for the guest', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    start(party);
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    expect(party.winnerUserIds.sort()).toEqual(['host', guestId].sort());
    const calls = vi.mocked(userStore.recordGame).mock.calls;
    expect(calls.map(([id]) => id)).toEqual(['host']);
  });

  it('the host can kick a guest mid-game; the guest cannot come back until the game ends', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    start(party);
    gameEngine.kickPlayer(party.roomCode, 'host', guestId);
    expect(removed).toHaveBeenCalledWith(party.roomCode, guestId, 'kicked');
    expect(() => gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true })).toThrow(QUIT_REJOIN_ERROR);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalledWith(guestId, expect.anything());
  });

  it('the host can kick a guest in setup', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.kickPlayer(party.roomCode, 'host', guestId);
    expect(party.players.has(guestId)).toBe(false);
    expect(removed).toHaveBeenCalledWith(party.roomCode, guestId, 'kicked');
  });

  it('a guest cannot kick anyone', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    expect(() => gameEngine.kickPlayer(party.roomCode, guestId, 'bob')).toThrow('Only the host can remove players.');
  });

  it('a guest who drops goes away and stays in the game with auto-calls', () => {
    configureTiming({ heartbeatTimeoutMs: 60 * 60_000 });
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.joinParty(party.roomCode, 'bob', 'BOB', 'player');
    start(party);
    gameEngine.handleDisconnect(party.roomCode, guestId, () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    const guest = party.players.get(guestId)!;
    expect(guest.away).toBe(true);
    expect(guest.quit).toBe(false);
    expect(party.turnOrder).toContain(guestId);
  });
});
