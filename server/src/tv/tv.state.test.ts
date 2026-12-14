import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { toTvState } from './tv.state';

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
});

describe('TV state in a teams room', () => {
  it('shows each seat\'s team and who finished, and never a board, teammates\' included', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    for (const id of ['bob', 'cat', 'dan']) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    for (const p of party.players.values()) {
      gameEngine.randomizeLayout(party.roomCode, p.userId);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    const tv = toTvState(party);
    expect(tv.teams).toBe(true);
    expect(tv.players.map((p) => p.team)).toEqual(['red', 'blue', 'red', 'blue']);
    expect(tv.finisherUserIds).toEqual([]);
    const text = JSON.stringify(tv);
    expect(text).not.toMatch(/layout|teammate|board/i);
    for (const p of party.players.values()) expect(text).not.toContain(JSON.stringify(p.layout));
  });
});
