import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { gameEngine } from './game.engine';
import { partyStore } from '../party/party.store';
import { ROOM_SNAPSHOT_VERSION, parseRoomSnapshot, snapshotBody } from '../party/room.snapshot';
import { PartyState } from '../types';

// "How it ended": each player gets their own board once the game is over,
// as it ended, and nobody ever gets anyone else's. A swap never shows: the
// replay plays the final board from the first call.

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...IDENTITY].reverse();

function startedParty(layouts: Record<string, number[]>): PartyState {
  const [admin, ...others] = Object.keys(layouts);
  const party = gameEngine.createParty(admin, admin.toUpperCase(), 'admin');
  for (const id of others) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player');
  for (const [id, layout] of Object.entries(layouts)) {
    gameEngine.setLayout(party.roomCode, id, [...layout]);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, admin);
  return party;
}

const currentTurn = (party: PartyState) => party.turnOrder[party.currentTurnIndex];

/** Calls 1, 2, 3... until the game ends. */
function playOut(party: PartyState): void {
  for (let n = 1; party.status === 'in_progress' && n <= 25; n++) {
    if (party.calledNumbers.includes(n)) continue;
    gameEngine.callNumber(party.roomCode, currentTurn(party), n);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const party of partyStore.all()) {
    gameEngine.clearTurnTimer(party.roomCode);
    gameEngine.clearAbandonTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    partyStore.remove(party.roomCode);
  }
  vi.useRealTimers();
});

describe('your own board history (yourReplay)', () => {
  it('is sent only once the game is over, and then only your own', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    expect('yourReplay' in gameEngine.toPublicState(party, 'ann')).toBe(false);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 13);
    expect('yourReplay' in gameEngine.toPublicState(party, 'bob')).toBe(false);

    playOut(party);
    expect(party.status).toBe('finished');
    const ann = gameEngine.toPublicState(party, 'ann');
    const bob = gameEngine.toPublicState(party, 'bob');
    expect(ann.yourReplay).toEqual({ initialLayout: IDENTITY });
    expect(bob.yourReplay).toEqual({ initialLayout: REVERSED });
    // A game played from the start has no baseline.
    expect('fromCalls' in ann.yourReplay!).toBe(false);
    // Nothing of Bob's board in Ann's state, and the other way round.
    expect(JSON.stringify(ann)).not.toContain(JSON.stringify(REVERSED));
    expect(JSON.stringify(bob)).not.toContain(JSON.stringify(IDENTITY));
  });

  it('after swaps: replays the final board from the first frame, with no swaps in it', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    gameEngine.swapOwnCells(party, 'bob', 0, 24);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 7);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 8);
    gameEngine.swapOwnCells(party, 'bob', 3, 10);
    expect(party.players.get('bob')!.layoutHistory!.swaps).toEqual([
      { a: 0, b: 24, afterCalls: 0 },
      { a: 3, b: 10, afterCalls: 2 },
    ]);

    playOut(party);
    const bob = gameEngine.toPublicState(party, 'bob');
    expect(bob.yourLayout).not.toEqual(REVERSED);
    expect(bob.yourReplay).toEqual({ initialLayout: bob.yourLayout });
    // Nothing in Bob's own state says he swapped: no moves, no swap log.
    expect(JSON.stringify(bob)).not.toMatch(/swap|moves|afterCalls/i);
    // Ann never swapped and never hears of Bob's swaps.
    const ann = gameEngine.toPublicState(party, 'ann');
    expect(ann.yourReplay).toEqual({ initialLayout: IDENTITY });
    expect(JSON.stringify(ann)).not.toContain('afterCalls');
    // A board nobody changed carries no list of changes at all: nothing hints that swaps exist.
    expect(JSON.stringify(ann)).not.toMatch(/swap|moves/i);
  });

  it('a winning swap: the replay shows the final board too', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    // Ann (IDENTITY) gets four lines from these, Bob (REVERSED) four too; nobody wins yet.
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24]) {
      gameEngine.callNumber(party.roomCode, currentTurn(party), n);
      if (party.status !== 'in_progress') break;
    }
    expect(party.status).toBe('in_progress');
    // Cells 21 and 24 hold 22 (called) and 25 (not): swapping them wins (see godMode.test.ts).
    gameEngine.swapOwnCells(party, 'ann', 21, 24);
    // The win counts on the next call (16 finishes no other line on either board).
    gameEngine.callNumber(party.roomCode, currentTurn(party), 16);
    expect(party.winnerUserIds).toEqual(['ann']);
    const ann = gameEngine.toPublicState(party, 'ann');
    expect(ann.yourReplay).toEqual({ initialLayout: ann.yourLayout });
    expect(ann.yourLayout[21]).toBe(25);
    expect(JSON.stringify(ann)).not.toMatch(/swap|moves|afterCalls/i);
  });

  it('copies: changing what was sent never changes the server copy', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    gameEngine.swapOwnCells(party, 'ann', 0, 1);
    playOut(party);
    const sent = gameEngine.toPublicState(party, 'ann').yourReplay!;
    sent.initialLayout[0] = 99;
    expect(party.players.get('ann')!.layout[0]).toBe(2);
    expect(party.players.get('ann')!.layoutHistory).toEqual({ initial: IDENTITY, swaps: [{ a: 0, b: 1, afterCalls: 0 }] });
  });

  it('stays while the room sits on game over, and goes when the room goes back to setup', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    playOut(party);
    vi.advanceTimersByTime(60_000);
    expect(gameEngine.toPublicState(party, 'bob').yourReplay).toBeDefined();
    gameEngine.restartGame(party.roomCode, 'ann');
    expect(party.status).toBe('setup');
    for (const p of party.players.values()) expect(p.layoutHistory).toBeUndefined();
    expect('yourReplay' in gameEngine.toPublicState(party, 'ann')).toBe(false);
  });

  it('a new game starts a new history', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    gameEngine.swapOwnCells(party, 'ann', 0, 1);
    playOut(party);
    gameEngine.restartGame(party.roomCode, 'ann');
    for (const [id, layout] of [['ann', REVERSED], ['bob', IDENTITY]] as const) {
      gameEngine.setLayout(party.roomCode, id, [...layout]);
      gameEngine.setReady(party.roomCode, id);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    expect(party.players.get('ann')!.layoutHistory).toEqual({ initial: REVERSED, swaps: [] });
  });

  it('is never sent to a bot seat', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    playOut(party);
    party.players.get('bob')!.bot = { level: 'easy' };
    expect('yourReplay' in gameEngine.toPublicState(party, 'bob')).toBe(false);
  });

  it('is never written to a snapshot; a restored game replays its final board from the restore', () => {
    const party = startedParty({ ann: IDENTITY, bob: REVERSED });
    gameEngine.swapOwnCells(party, 'bob', 0, 24);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 5);
    const body = snapshotBody(party);
    const text = JSON.stringify(body);
    expect(text).not.toContain('layoutHistory');
    expect(text).not.toContain('afterCalls');
    expect(text).not.toContain('swaps');

    const parsed = parseRoomSnapshot({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: body });
    if (!parsed.ok) throw new Error(parsed.error);
    partyStore.remove(party.roomCode);
    gameEngine.clearTurnTimer(party.roomCode);
    for (const userId of party.players.keys()) gameEngine.clearDisconnectTimer(party.roomCode, userId);
    gameEngine.restoreParty(parsed.party);
    const restored = partyStore.get(party.roomCode)!;
    const savedBob = [...REVERSED];
    [savedBob[0], savedBob[24]] = [savedBob[24], savedBob[0]];
    // It starts after the one call made before the restart: the board before that is unknown.
    expect(restored.players.get('bob')!.layoutHistory).toEqual({ initial: savedBob, swaps: [], fromCalls: 1 });
    gameEngine.swapOwnCells(restored, 'bob', 1, 2);
    playOut(restored);
    expect(restored.status).toBe('finished');
    const bob = gameEngine.toPublicState(restored, 'bob').yourReplay!;
    expect(bob).toEqual({ initialLayout: restored.players.get('bob')!.layout, fromCalls: 1 });
  });
});
