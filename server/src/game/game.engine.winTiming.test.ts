import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import {
  AWAY_TURN_DELAY_MS,
  DEFAULT_TIMING,
  DISCONNECT_GRACE_MS,
  TURN_GRACE_MS,
  TURN_TIMEOUT_MS,
  configureTiming,
  gameEngine,
} from './game.engine';
import { partyStore } from '../party/party.store';
import { userStore } from '../db/userStore';
import { PartyState } from '../types';

/**
 * "I tapped the number I knew would win, but somebody else won."
 *
 * These pin down the ways a winning tap can lose: a tap that lands as the
 * turn clock runs out (the server used to auto-call a different number for
 * that player the same instant, which could finish someone else's board),
 * what a late tap is told, and that a call finishing several boards at once
 * makes every one of them a winner, away players included.
 */

/** 1..25 row-major. With NEAR_WIN called it has rows 0-2 and column 0 (4 lines), and only 17 finishes a 5th (the anti-diagonal). */
const NEEDS_17 = Array.from({ length: 25 }, (_, i) => i + 1);
/** The same board with 17 and 18 swapped: 4 lines with NEAR_WIN called, and only 18 finishes the 5th. */
const NEEDS_18 = NEEDS_17.map((n) => (n === 17 ? 18 : n === 18 ? 17 : n));
/** 17 numbers: neither board above reaches 5 lines with these, both have 4. */
const NEAR_WIN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21];
/** 22..25 on the main diagonal: never more than 2 lines with 1..21 called. */
const LOSER = (() => {
  const layout: number[] = [];
  const high = new Map([[0, 22], [6, 23], [12, 24], [18, 25]]);
  let next = 1;
  for (let i = 0; i < 25; i++) layout.push(high.get(i) ?? next++);
  return layout;
})();

const currentTurn = (party: PartyState) => party.turnOrder[party.currentTurnIndex];

/**
 * Starts a game whose turn order is the join order (Math.random pinned so
 * the shuffle keeps it), each player with the given board.
 */
function startedInJoinOrder(layouts: Record<string, number[]>): PartyState {
  const [admin, ...others] = Object.keys(layouts);
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  for (const [id, layout] of Object.entries(layouts)) {
    gameEngine.setLayout(party.roomCode, id, layout);
    gameEngine.setReady(party.roomCode, id);
  }
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.9999);
  gameEngine.startGame(party.roomCode, admin);
  random.mockRestore();
  expect(party.turnOrder).toEqual(Object.keys(layouts));
  return party;
}

/** Calls these numbers in turn order, whoever is up. */
function callInTurn(party: PartyState, numbers: number[]): void {
  for (const n of numbers) gameEngine.callNumber(party.roomCode, currentTurn(party), n);
}

/**
 * Two players, 17 calls in: it is Bea's turn and 17 wins for her; 18 would
 * win for Al. With Math.random at 0 the auto-call picks the second-lowest
 * number left, 18, so a timed-out turn hands the game to Al.
 */
function bothOneAway(): PartyState {
  const party = startedInJoinOrder({ al: NEEDS_18, bea: NEEDS_17 });
  callInTurn(party, NEAR_WIN);
  expect(party.status).toBe('in_progress');
  expect(currentTurn(party)).toBe('bea');
  vi.spyOn(Math, 'random').mockReturnValue(0);
  return party;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(userStore.recordGame).mockReset();
  gameEngine.onStateChange(() => {});
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  configureTiming(DEFAULT_TIMING);
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('a tap right as the turn clock runs out', () => {
  it('a winning tap that lands just after the shown deadline still counts', () => {
    const party = bothOneAway();
    const shownDeadline = gameEngine.toPublicState(party, 'bea').turnEndsAt!;
    // The client's ring hits zero, Bea taps 17, and the tap reaches the server a moment later.
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + 300);
    expect(Date.now()).toBe(shownDeadline + 300);
    gameEngine.callNumber(party.roomCode, 'bea', 17);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual(['bea']);
    expect(party.calls.at(-1)).toMatchObject({ number: 17, byUserId: 'bea', auto: false });
  });

  it('the deadline players see is unchanged; the auto-call waits out a short grace after it', () => {
    const party = bothOneAway();
    const startedAt = Date.now();
    expect(gameEngine.toPublicState(party, 'bea').turnEndsAt).toBe(startedAt + TURN_TIMEOUT_MS);
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS - 1);
    expect(party.calls).toHaveLength(NEAR_WIN.length);
    vi.advanceTimersByTime(1);
    expect(party.calls.at(-1)).toMatchObject({ number: 18, byUserId: 'bea', auto: true });
    // The auto-call finished Al's board: a legitimate win for him.
    expect(party.winnerUserIds).toEqual(['al']);
  });

  it('the grace is short: under two seconds', () => {
    expect(TURN_GRACE_MS).toBeGreaterThanOrEqual(1_000);
    expect(TURN_GRACE_MS).toBeLessThan(2_000);
  });

  it('an away player gets no grace: their turn is auto-called on time', () => {
    configureTiming({ disconnectGraceMs: 5_000 });
    const party = startedInJoinOrder({ al: LOSER, bea: LOSER });
    gameEngine.handleDisconnect(party.roomCode, 'al', () => {});
    vi.advanceTimersByTime(5_000);
    expect(party.players.get('al')!.away).toBe(true);
    expect(party.calls).toHaveLength(0);
    vi.advanceTimersByTime(AWAY_TURN_DELAY_MS);
    expect(party.calls).toHaveLength(1);
    expect(party.calls[0]).toMatchObject({ byUserId: 'al', auto: true });
  });

  it('a tap that arrives after the auto-call is told its number was called for it', () => {
    const party = startedInJoinOrder({ al: LOSER, bea: LOSER });
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS);
    const auto = party.calls[0];
    expect(auto).toMatchObject({ byUserId: 'al', auto: true });
    const other = auto.number === 1 ? 2 : 1;
    expect(() => gameEngine.callNumber(party.roomCode, 'al', other)).toThrow(
      `Too late: your time ran out and ${auto.number} was called for you.`
    );
  });

  it('a tap that arrives after the game ended says the game is over', () => {
    const party = bothOneAway();
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS);
    expect(party.status).toBe('finished');
    expect(() => gameEngine.callNumber(party.roomCode, 'bea', 17)).toThrow('Too late: the game is already over.');
  });
});

describe('every board is checked on every call', () => {
  it('one call that finishes two boards, one of them away, makes both co-winners and records both wins', () => {
    configureTiming({ turnTimeoutMs: 60 * 60_000, awayTurnDelayMs: 60 * 60_000 });
    const party = startedInJoinOrder({ al: NEEDS_17, bea: NEEDS_17, cy: LOSER });
    callInTurn(party, NEAR_WIN);
    gameEngine.handleDisconnect(party.roomCode, 'bea', () => {});
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(party.players.get('bea')!.away).toBe(true);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 17);
    expect(party.winnerUserIds.sort()).toEqual(['al', 'bea']);
    expect(party.players.get('al')!.linesCompleted).toBe(5);
    expect(party.players.get('bea')!.linesCompleted).toBe(5);
    const won = Object.fromEntries(vi.mocked(userStore.recordGame).mock.calls.map(([id, r]) => [id, r.won]));
    expect(won).toEqual({ al: true, bea: true, cy: false });
  });

  it('an auto-call is checked against every board, not just the timed-out player', () => {
    const party = bothOneAway();
    vi.advanceTimersByTime(TURN_TIMEOUT_MS + TURN_GRACE_MS);
    // 18 was called for Bea but finished Al's board, not hers.
    expect(party.winnerUserIds).toEqual(['al']);
    expect(party.players.get('bea')!.linesCompleted).toBe(4);
  });
});
