import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyState, PlayerState } from '../types';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn(() => ['first-bingo']), recordPractice: vi.fn(() => []), avatarOf: vi.fn(() => null) },
}));

import { userStore } from '../db/userStore';
import { onBadgesEarned, recordResult } from './game.result';

const layout = Array.from({ length: 25 }, (_, i) => i + 1);
const seat = (userId: string, more: Partial<PlayerState> = {}) =>
  [userId, { userId, displayName: userId, layout, guest: false, bot: null, quit: false, ...more } as PlayerState] as const;

function party(...seats: ReturnType<typeof seat>[]): PartyState {
  return { roomCode: 'ROOM', players: new Map(seats), calledNumbers: [1, 2, 3, 4, 5], calls: [], winnerUserIds: ['me'] } as unknown as PartyState;
}

beforeEach(() => vi.clearAllMocks());

describe('recordResult', () => {
  it('writes history for a game of people and announces new badges', () => {
    const heard: unknown[] = [];
    const stop = onBadgesEarned((...args) => heard.push(args));
    const p = party(seat('me'), seat('ava'));
    recordResult(p, p.players.get('me')!, true, false);
    stop();
    expect(userStore.recordGame).toHaveBeenCalledWith('me', expect.objectContaining({ won: true, calls: 5, opponentIds: ['ava'] }));
    expect(userStore.recordPractice).not.toHaveBeenCalled();
    expect(heard).toEqual([['me', 'ROOM', ['first-bingo']]]);
  });

  it('a practice game only counts toward the record against each bot level, never history', () => {
    const p = party(seat('me'), seat('bot-1', { bot: { level: 'hard' } as PlayerState['bot'] }), seat('bot-2', { bot: { level: 'easy' } as PlayerState['bot'] }));
    recordResult(p, p.players.get('me')!, false, true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
    expect(userStore.recordPractice).toHaveBeenCalledWith('me', ['hard', 'easy'], false, expect.any(Number));
  });

  it('writes nothing for guests and bots', () => {
    const p = party(seat('guest-1', { guest: true }), seat('bot-1', { bot: { level: 'easy' } as PlayerState['bot'] }));
    recordResult(p, p.players.get('guest-1')!, true, false);
    recordResult(p, p.players.get('bot-1')!, true, false);
    expect(userStore.recordGame).not.toHaveBeenCalled();
    expect(userStore.recordPractice).not.toHaveBeenCalled();
  });
});
