import { afterEach, describe, expect, it, vi } from 'vitest';
import { gameEngine, setGameRecorder, setSeatAvatarSource } from './game.engine';
import { partyStore } from '../party/party.store';
import type { PartyState, PlayerState } from '../types';

// The shared engine imports no store: whoever runs it (the server, or a
// browser playing offline) plugs in where results go and what avatar a seat
// shows. Until then nothing is recorded and no seat has an avatar.

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

afterEach(() => {
  setGameRecorder(null);
  setSeatAvatarSource(null);
  for (const party of partyStore.all()) {
    gameEngine.clearTurnTimer(party.roomCode);
    gameEngine.clearAbandonTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    partyStore.remove(party.roomCode);
  }
});

/** Two players with identical cards: both finish their lines on the same call. */
function playToTheEnd(guest = false): PartyState {
  const party = gameEngine.createParty('id-ann', 'ANN', 'admin');
  if (guest) gameEngine.joinParty(party.roomCode, 'guest-ben', 'Ben', 'player', { guest: true });
  else gameEngine.joinParty(party.roomCode, 'id-ben', 'BEN', 'player');
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, 'id-ann');
  for (let n = 1; party.status === 'in_progress' && n <= 25; n++) {
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  }
  return party;
}

describe('setGameRecorder', () => {
  it('records nothing until a recorder is plugged in', () => {
    const party = playToTheEnd();
    expect(party.status).toBe('finished');
  });

  it('gets each account seat once when the game ends, with whether it won', () => {
    const recorder = vi.fn<(party: PartyState, player: PlayerState, won: boolean, quit: boolean) => void>();
    setGameRecorder(recorder);
    const party = playToTheEnd();
    expect(party.status).toBe('finished');
    const calls = recorder.mock.calls.map(([p, player, won, quit]) => [p.roomCode, player.userId, won, quit]);
    expect(calls.sort()).toEqual([
      [party.roomCode, 'id-ann', true, false],
      [party.roomCode, 'id-ben', true, false],
    ]);
  });

  it('never gets a guest seat', () => {
    const recorder = vi.fn();
    setGameRecorder(recorder);
    playToTheEnd(true);
    expect(recorder.mock.calls.map(([, player]) => player.userId)).toEqual(['id-ann']);
  });
});

describe('setSeatAvatarSource', () => {
  it('shows no avatar until a source is plugged in, then the one it gives', () => {
    const party = gameEngine.createParty('id-ann', 'ANN', 'admin');
    expect(gameEngine.toPublicState(party, 'id-ann').players[0].avatar).toBeNull();

    setSeatAvatarSource((p) => (p.userId === 'id-ann' ? { emoji: '🦊', color: 'coral', photoUrl: null } : null));
    expect(gameEngine.toPublicState(party, 'id-ann').players[0].avatar).toEqual({ emoji: '🦊', color: 'coral', photoUrl: null });
  });
});
