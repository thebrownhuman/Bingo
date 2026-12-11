import { describe, expect, it } from 'vitest';
import { PartyState, PlayerState } from '../types';
import { PushAlerts, roomTag, roomUrl } from './push.alerts';
import { PushAlert } from './push.service';

function player(userId: string, extra: Partial<PlayerState> = {}): PlayerState {
  return {
    userId,
    displayName: userId.toUpperCase(),
    role: 'player',
    layout: [],
    ready: true,
    connected: true,
    disconnectedAt: null,
    lastSeenAt: Date.now(),
    linesCompleted: 0,
    quit: false,
    guest: false,
    bot: null,
    away: false,
    ...extra,
  };
}

function party(players: PlayerState[], extra: Partial<PartyState> = {}): PartyState {
  return {
    roomCode: 'AB12',
    adminUserId: players[0].userId,
    status: 'setup',
    maxPlayers: 8,
    players: new Map(players.map((p) => [p.userId, p])),
    turnOrder: [],
    currentTurnIndex: 0,
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    createdAt: 1,
    finishedAt: null,
    ...extra,
  };
}

function start(p: PartyState): void {
  p.status = 'in_progress';
  p.turnOrder = [...p.players.keys()];
  p.currentTurnIndex = 0;
}

function call(p: PartyState, n: number): void {
  const by = p.turnOrder[p.currentTurnIndex];
  p.calledNumbers.push(n);
  p.calls.push({ number: n, byUserId: by, auto: false, at: Date.now() });
  p.currentTurnIndex = (p.currentTurnIndex + 1) % p.turnOrder.length;
}

function setup(looking: Set<string>) {
  const sent: { userId: string; alert: PushAlert }[] = [];
  const alerts = new PushAlerts({
    send: (userId, alert) => sent.push({ userId, alert }),
    isLooking: (userId) => looking.has(userId),
  });
  return { alerts, sent };
}

describe('PushAlerts', () => {
  it('sends "Game started" only to seated players who are not looking, with the room tag and url', () => {
    const looking = new Set(['host']);
    const { alerts, sent } = setup(looking);
    const p = party([player('host'), player('ann'), player('bob')]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    expect(sent.map((s) => s.userId).sort()).toEqual(['ann', 'bob']);
    for (const { alert } of sent) {
      expect(alert.title).toBe('Game started');
      expect(alert.tag).toBe(roomTag('AB12'));
      expect(alert.url).toBe(roomUrl('AB12'));
      expect(alert.url).toBe('/bingo/room/AB12');
    }
  });

  it('tells the first player it is their turn in the start alert, and does not send a second turn alert', () => {
    const { alerts, sent } = setup(new Set());
    const p = party([player('ann'), player('bob')]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    alerts.onStateChange(p);
    const toAnn = sent.filter((s) => s.userId === 'ann');
    expect(toAnn).toHaveLength(1);
    expect(toAnn[0].alert.body).toContain('up first');
  });

  it('sends "Your turn" at most once per turn, and again on the next turn', () => {
    const looking = new Set(['ann']);
    const { alerts, sent } = setup(looking);
    const p = party([player('ann'), player('bob')]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    sent.length = 0;
    call(p, 1); // bob's turn
    alerts.onStateChange(p);
    alerts.onStateChange(p);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId: 'bob', alert: { title: 'Your turn' } });
    call(p, 2); // ann (looking)
    alerts.onStateChange(p);
    call(p, 3); // bob again
    alerts.onStateChange(p);
    expect(sent.map((s) => s.userId)).toEqual(['bob', 'bob']);
  });

  it('does not alert a player who is looking, but does once they stop looking during their turn', () => {
    const looking = new Set(['ann', 'bob']);
    const { alerts, sent } = setup(looking);
    const p = party([player('ann'), player('bob')]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    call(p, 1);
    alerts.onStateChange(p);
    expect(sent).toHaveLength(0);
    looking.delete('bob');
    alerts.onStoppedLooking(p, 'bob');
    alerts.onStoppedLooking(p, 'bob');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId: 'bob', alert: { title: 'Your turn' } });
    // Not their turn: nothing.
    looking.delete('ann');
    alerts.onStoppedLooking(p, 'ann');
    expect(sent).toHaveLength(1);
  });

  it('never alerts bots or guests', () => {
    const { alerts, sent } = setup(new Set(['host']));
    const p = party([
      player('host'),
      player('bot-1', { bot: { level: 'easy' } }),
      player('guest-1', { guest: true }),
      player('bot-2'), // id alone is enough
    ]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    for (let n = 1; n <= 8; n++) {
      call(p, n);
      alerts.onStateChange(p);
      alerts.onStoppedLooking(p, p.turnOrder[p.currentTurnIndex]);
    }
    expect(sent).toHaveLength(0);
  });

  it('skips away and quit players for turn alerts', () => {
    const { alerts, sent } = setup(new Set(['ann']));
    const p = party([player('ann'), player('bob', { away: true, connected: false }), player('cat', { quit: true })]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    // bob is away: game start yes, but no turn alert on his turns
    expect(sent.map((s) => s.alert.title)).toEqual(['Game started']);
    call(p, 1);
    alerts.onStateChange(p);
    call(p, 2);
    alerts.onStateChange(p);
    expect(sent).toHaveLength(1);
  });

  it('does not treat a restored game as just started, but still alerts its current turn', () => {
    const { alerts, sent } = setup(new Set());
    const p = party([player('ann'), player('bob')]);
    start(p);
    call(p, 1);
    alerts.onStateChange(p);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId: 'bob', alert: { title: 'Your turn' } });
  });

  it('alerts the host when a guest joins, unless the host is looking', () => {
    const looking = new Set<string>();
    const { alerts, sent } = setup(looking);
    const p = party([player('host'), player('guest-1', { guest: true })]);
    alerts.onGuestJoined(p, 'Mary');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId: 'host', alert: { body: 'Mary joined room AB12 as a guest', tag: roomTag('AB12') } });
    looking.add('host');
    alerts.onGuestJoined(p, 'Tom');
    expect(sent).toHaveLength(1);
  });

  it('a new game after a restart alerts again from its first turn', () => {
    const { alerts, sent } = setup(new Set());
    const p = party([player('ann'), player('bob')]);
    alerts.onStateChange(p);
    start(p);
    alerts.onStateChange(p);
    p.status = 'setup';
    p.calls = [];
    p.calledNumbers = [];
    alerts.onStateChange(p);
    sent.length = 0;
    start(p);
    alerts.onStateChange(p);
    expect(sent.filter((s) => s.alert.title === 'Game started')).toHaveLength(2);
  });

});
