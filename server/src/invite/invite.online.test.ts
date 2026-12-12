import { describe, expect, it } from 'vitest';
import { PartyState, PlayerState } from '../types';
import {
  DEFAULT_INVITE_LIMITS,
  INVITE_FULL_ERROR,
  INVITE_HOST_ONLY_ERROR,
  INVITE_PRACTICE_ERROR,
  INVITE_SETUP_ONLY_ERROR,
  InviteLimiter,
  inviteAlert,
  inviteBlock,
  pickInviteRecipients,
} from './invite.online';

function seat(userId: string, extra: Partial<PlayerState> = {}): PlayerState {
  return {
    userId,
    displayName: userId.toUpperCase(),
    role: 'player',
    layout: [],
    ready: false,
    connected: true,
    disconnectedAt: null,
    lastSeenAt: 0,
    linesCompleted: 0,
    quit: false,
    away: false,
    guest: false,
    bot: null,
    deviceKey: null,
    ...extra,
  } as PlayerState;
}

function party(roomCode: string, adminUserId: string, seats: PlayerState[], extra: Partial<PartyState> = {}): PartyState {
  return {
    roomCode,
    adminUserId,
    status: 'setup',
    maxPlayers: 8,
    players: new Map(seats.map((s) => [s.userId, s])),
    ...extra,
  } as PartyState;
}

describe('inviteBlock', () => {
  it('lets the host of a setup room with a free seat invite', () => {
    expect(inviteBlock(party('AB12', 'host', [seat('host')]), 'host')).toBeNull();
  });

  it('refuses anyone but the host, a host-less room, a started or finished game, practice and a full room', () => {
    const room = party('AB12', 'host', [seat('host'), seat('ann')]);
    expect(inviteBlock(room, 'ann')).toBe(INVITE_HOST_ONLY_ERROR);
    expect(inviteBlock(party('AB12', '', [seat('ann')]), '')).toBe(INVITE_HOST_ONLY_ERROR);
    expect(inviteBlock({ ...room, status: 'in_progress' }, 'host')).toBe(INVITE_SETUP_ONLY_ERROR);
    expect(inviteBlock({ ...room, status: 'finished' }, 'host')).toBe(INVITE_SETUP_ONLY_ERROR);
    expect(inviteBlock(party('AB12', 'host', [seat('host'), seat('bot-1', { bot: { level: 'easy' } })]), 'host')).toBe(INVITE_PRACTICE_ERROR);
    expect(inviteBlock({ ...room, maxPlayers: 2 }, 'host')).toBe(INVITE_FULL_ERROR);
  });
});

describe('pickInviteRecipients', () => {
  it('skips the sender, guests, bots, players seated here and players in a game in progress', () => {
    const here = party('AB12', 'host', [seat('host'), seat('seated')]);
    const playing = party('CD34', 'gamer', [seat('gamer'), seat('quitter', { quit: true })], { status: 'in_progress' });
    const done = party('GH78', 'winner', [seat('winner')], { status: 'finished' });
    const online = ['host', 'seated', 'guest-1', 'bot-2', 'gamer', 'quitter', 'winner', 'idle'];
    expect(pickInviteRecipients(online, here, 'host', [here, playing, done])).toEqual(['quitter', 'winner', 'idle']);
  });

  it('skips players seated in another room that is still in setup: they could not join', () => {
    const here = party('AB12', 'host', [seat('host')]);
    const waiting = party('EF56', 'other', [seat('other'), seat('waiter')]);
    const online = ['host', 'other', 'waiter', 'idle'];
    expect(pickInviteRecipients(online, here, 'host', [here, waiting])).toEqual(['idle']);
  });
});

describe('inviteAlert', () => {
  it('opens the join link, with its own tag and a short TTL', () => {
    expect(inviteAlert('Maya', 'AB12')).toEqual({
      title: 'Join a game?',
      body: 'Maya invites you to room AB12',
      tag: 'bingo-invite-AB12',
      url: '/bingo/join/AB12',
      ttl: 90,
    });
  });
});

describe('InviteLimiter', () => {
  it('allows one invite per room per 2 minutes', () => {
    let now = 1_000_000;
    const limiter = new InviteLimiter(DEFAULT_INVITE_LIMITS, () => now);
    expect(limiter.retryAfterMs('AB12:1', 'host')).toBe(0);
    limiter.record('AB12:1', 'host');
    now += 15_000;
    expect(limiter.retryAfterMs('AB12:1', 'host')).toBe(105_000);
    // Another host's room is its own window.
    expect(limiter.retryAfterMs('CD34:1', 'other')).toBe(0);
    now += 105_000;
    expect(limiter.retryAfterMs('AB12:1', 'host')).toBe(0);
  });

  it('allows at most 5 invites per host per 30 minutes, across rooms', () => {
    let now = 0;
    const limiter = new InviteLimiter(DEFAULT_INVITE_LIMITS, () => now);
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.retryAfterMs(`R${i}`, 'host')).toBe(0);
      limiter.record(`R${i}`, 'host');
      now += 3 * 60_000;
    }
    // First invite at 0, now 15 min: the oldest leaves the window at 30 min.
    expect(limiter.retryAfterMs('R9', 'host')).toBe(15 * 60_000);
    now = 30 * 60_000;
    expect(limiter.retryAfterMs('R9', 'host')).toBe(0);
  });
});
