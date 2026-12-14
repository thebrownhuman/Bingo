import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const recordGame = vi.hoisted(() => vi.fn());

vi.mock('../db/userStore', () => ({
  userStore: { recordGame, flush: async () => undefined, hasGodMode: () => false },
}));

import { countCompletedLines } from '../game/board.util';
import { DEFAULT_TIMING, configureTiming, gameEngine, setGodModeCheck } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { ROOM_SNAPSHOT_VERSION, parseRoomSnapshot, snapshotBody } from '../party/room.snapshot';
import { hintViewOf } from '../hints/hints';
import { InProcessHub } from '../bot/bot.inprocess';
import { toTvState } from '../tv/tv.state';
import { BOT_LEVELS, BotLevel, PartyState } from '../types';

/**
 * A God mode swap never ends the game: a board it completes wins on the next
 * call, whoever makes it. Until that call, everything anyone else can see
 * (their state, a bot's view, a hint's view, a TV) still has the swapper's line
 * count from the last call. The swapper alone sees their swaps, in a log.
 */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
/** On IDENTITY these calls make rows 1-3 and column 4 (4 lines). Cell 21 holds 22 (called), cell 24 holds 25 (not). */
const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
/** Swapping cells 21 and 24 completes column 5 and the main diagonal: 6 lines, a win. */
const WIN_SWAP = { a: 21, b: 24 };
/** The uncalled numbers on both diagonals: no line at all with CALLED, and none from 16, 17, 18, 21 or 23 alone. */
const NO_LINES = (() => {
  const uncalled = IDENTITY.filter((n) => !CALLED.includes(n));
  const cells = [0, 6, 12, 18, 24, 4];
  const layout: number[] = Array(25).fill(0);
  cells.forEach((cell, i) => (layout[cell] = uncalled[i]));
  const rest = [...CALLED];
  for (let i = 0; i < 25; i++) if (!cells.includes(i)) layout[i] = rest.shift()!;
  return layout;
})();

const HOLDER = 'ann';

/** Ann (the holder) and the others in `boards`, at the CALLED position with `turnOf` on turn. `bots` seats bots of those levels. */
function gameAt(boards: Record<string, number[]>, turnOf: string, bots: Record<string, BotLevel> = {}): PartyState {
  const party = gameEngine.createParty(HOLDER, 'Ann', 'player');
  for (const id of Object.keys(boards)) {
    if (id !== HOLDER) gameEngine.joinParty(party.roomCode, id, id.toUpperCase(), 'player', bots[id] ? { bot: bots[id] } : {});
  }
  for (const [id, layout] of Object.entries(boards)) {
    gameEngine.setLayout(party.roomCode, id, [...layout]);
    gameEngine.setReady(party.roomCode, id);
  }
  gameEngine.startGame(party.roomCode, HOLDER);
  party.calledNumbers = [...CALLED];
  party.calls = CALLED.map((number, i) => ({ number, byUserId: party.turnOrder[i % party.turnOrder.length], auto: false, at: 1_000 + i }));
  for (const p of party.players.values()) p.linesCompleted = countCompletedLines(p.layout, party.calledNumbers);
  party.currentTurnIndex = party.turnOrder.indexOf(turnOf);
  gameEngine.scheduleTurnTimer(party);
  return party;
}

/** What `viewer` receives, minus the per-send clock. */
function seenBy(party: PartyState, viewer: string): Record<string, unknown> {
  const { serverNow: _serverNow, ...rest } = gameEngine.toPublicState(party, viewer);
  return JSON.parse(JSON.stringify(rest));
}

function linesOf(party: PartyState, viewer: string, of = HOLDER): number {
  return gameEngine.toPublicState(party, viewer).players.find((p) => p.userId === of)!.linesCompleted;
}

beforeEach(() => {
  vi.useFakeTimers();
  setGodModeCheck((id) => id === HOLDER);
});

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
  setGodModeCheck(() => false);
  recordGame.mockClear();
  vi.useRealTimers();
});

describe('a swap that completes BINGO', () => {
  it('does not end the game: no winner, no history, nothing new for anyone', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    const bobBefore = seenBy(party, 'bob');
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);

    expect(party.status).toBe('in_progress');
    expect(party.winnerUserIds).toEqual([]);
    expect(recordGame).not.toHaveBeenCalled();
    expect(seenBy(party, 'bob')).toEqual(bobBefore);
    // The holder sees their real board and its count, and no win.
    const own = gameEngine.toPublicState(party, HOLDER);
    expect(own.status).toBe('in_progress');
    expect(own.winnerUserIds).toEqual([]);
    expect(linesOf(party, HOLDER)).toBe(6);
    expect(own.yourLayout[WIN_SWAP.a]).toBe(25);
  });

  it('wins on the next call by another player', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    gameEngine.callNumber(party.roomCode, 'bob', 16);

    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual([HOLDER]);
    expect(linesOf(party, 'bob')).toBe(countCompletedLines(party.players.get(HOLDER)!.layout, party.calledNumbers));
    expect(recordGame).toHaveBeenCalledWith(HOLDER, expect.objectContaining({ won: true }));
    expect(recordGame).toHaveBeenCalledWith('bob', expect.objectContaining({ won: false }));
  });

  it('wins on the next call when it is an auto-call', () => {
    configureTiming({ turnTimeoutMs: 1_000, turnGraceMs: 0 });
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    expect(party.status).toBe('in_progress');

    vi.advanceTimersByTime(1_000);
    expect(party.calls).toHaveLength(CALLED.length + 1);
    expect(party.calls.at(-1)).toMatchObject({ byUserId: 'bob', auto: true });
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual([HOLDER]);
  });

  it('shares the win with anyone that same call takes to 5 lines', () => {
    // Bob has IDENTITY too (4 lines): Cat calling 25 gives him column 5 and the diagonal.
    const party = gameAt({ ann: IDENTITY, bob: IDENTITY, cat: NO_LINES }, 'cat');
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    expect(party.status).toBe('in_progress');

    gameEngine.callNumber(party.roomCode, 'cat', 25);
    expect(party.status).toBe('finished');
    expect([...party.winnerUserIds].sort()).toEqual([HOLDER, 'bob']);
  });

  it('a call that brings nobody else to 5 still makes the holder the only winner on their own turn', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, HOLDER);
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    expect(party.status).toBe('in_progress');
    gameEngine.callNumber(party.roomCode, HOLDER, 17);
    expect(party.winnerUserIds).toEqual([HOLDER]);
  });
});

describe('public line counts wait for the next call', () => {
  it("another player's view of the holder is unchanged after a swap and updates on the next call", () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES, cat: NO_LINES }, 'bob');
    const before = { bob: seenBy(party, 'bob'), cat: seenBy(party, 'cat') };
    // Moves the uncalled 16 into row 1: the holder drops from 4 lines to 3, privately.
    gameEngine.swapOwnCells(party, HOLDER, 0, 15);
    expect(linesOf(party, HOLDER)).toBe(3);
    expect(seenBy(party, 'bob')).toEqual(before.bob);
    expect(seenBy(party, 'cat')).toEqual(before.cat);
    expect(linesOf(party, 'bob')).toBe(4);

    gameEngine.callNumber(party.roomCode, 'bob', 23);
    expect(party.status).toBe('in_progress');
    expect(linesOf(party, 'bob')).toBe(countCompletedLines(party.players.get(HOLDER)!.layout, party.calledNumbers));
    expect(linesOf(party, 'bob')).toBe(3);
  });

  it("bots of every level read the last call's count, never the swapped board's", () => {
    const bots = Object.fromEntries(BOT_LEVELS.map((level) => [`bot_${level}`, level])) as Record<string, BotLevel>;
    const boards: Record<string, number[]> = { ann: IDENTITY, bob: NO_LINES };
    for (const id of Object.keys(bots)) boards[id] = NO_LINES;
    const party = gameAt(boards, 'bob', bots);

    // A bot's whole input is its seat's snapshot (see bot.inprocess.ts), whatever its level.
    const hub = new InProcessHub();
    const viewOf = (id: string) => JSON.parse(JSON.stringify({ ...hub.seat(party.roomCode, id).snapshot()!, serverNow: 0 }));
    const before = Object.keys(bots).map(viewOf);
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    Object.keys(bots).forEach((id, i) => {
      const view = viewOf(id);
      expect(view.players.find((p: { userId: string }) => p.userId === HOLDER).linesCompleted).toBe(4);
      expect(view).toEqual(before[i]);
    });
  });

  it('a hint view (anyone\'s) is exactly what it was before the swap', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES, cat: NO_LINES }, 'bob');
    const before = { bob: hintViewOf(party, 'bob'), cat: hintViewOf(party, 'cat') };
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    expect(hintViewOf(party, 'bob')).toEqual(before.bob);
    expect(hintViewOf(party, 'cat')).toEqual(before.cat);
    expect(hintViewOf(party, 'bob').players.find((p) => p.userId === HOLDER)!.linesCompleted).toBe(4);
  });

  it('a TV shows the count from the last call and nothing of the swaps, during the game and after it', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    const tv = () => JSON.parse(JSON.stringify({ ...toTvState(party), serverNow: 0 }));
    const tvLines = () => toTvState(party).players.find((p) => p.userId === HOLDER)!.linesCompleted;
    const secret = /swap|moves|afterCalls|yourLayout|replay|godMode|suggestion/i;
    const before = tv();
    // TVs hear of a room through the engine's state changes: a swap makes none.
    const changed = vi.fn();
    const stop = gameEngine.subscribe({ stateChange: changed });
    gameEngine.swapOwnCells(party, HOLDER, 0, 1);
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    stop();
    expect(changed).not.toHaveBeenCalled();
    expect(tv()).toEqual(before);
    expect(tvLines()).toBe(4);
    expect(JSON.stringify(toTvState(party))).not.toMatch(secret);

    // The next call ends the game: the TV gets the count from it, and still no swaps or replay.
    gameEngine.callNumber(party.roomCode, 'bob', 16);
    expect(party.status).toBe('finished');
    expect(tvLines()).toBe(countCompletedLines(party.players.get(HOLDER)!.layout, party.calledNumbers));
    expect(tvLines()).toBe(6);
    expect(JSON.stringify(toTvState(party))).not.toMatch(secret);
  });
});

describe('the private swap log', () => {
  it('lists the two numbers and the call they came after, for the swapper alone', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    expect('yourSwapLog' in gameEngine.toPublicState(party, HOLDER)).toBe(false);
    gameEngine.swapOwnCells(party, HOLDER, 0, 15);
    gameEngine.callNumber(party.roomCode, 'bob', 23);
    gameEngine.swapOwnCells(party, HOLDER, 15, 0);
    gameEngine.swapOwnCells(party, HOLDER, 5, 6);

    expect(gameEngine.toPublicState(party, HOLDER).yourSwapLog).toEqual([
      { numbers: [1, 16], afterCalls: CALLED.length },
      { numbers: [1, 16], afterCalls: CALLED.length + 1 },
      { numbers: [6, 7], afterCalls: CALLED.length + 1 },
    ]);
    // Nowhere else: not another player's state, not a bot's, not the snapshot on disk.
    for (const text of [JSON.stringify(gameEngine.toPublicState(party, 'bob')), JSON.stringify(snapshotBody(party))]) {
      expect(text).not.toMatch(/swap/i);
    }
  });

  it('needs the power: a revoked holder gets no log', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(party, HOLDER, 0, 1);
    setGodModeCheck(() => false);
    expect('yourSwapLog' in gameEngine.toPublicState(party, HOLDER)).toBe(false);
  });

  it('goes with the game: the finished state carries no log, and the replay only the final board', () => {
    const party = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(party, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    gameEngine.callNumber(party.roomCode, 'bob', 16);
    const own = gameEngine.toPublicState(party, HOLDER);
    expect('yourSwapLog' in own).toBe(false);
    expect(own.yourReplay).toEqual({ initialLayout: party.players.get(HOLDER)!.layout });
    expect(JSON.stringify(own)).not.toMatch(/swap|moves|afterCalls/i);
  });
});

describe('restore from a snapshot', () => {
  /** `party` saved to disk and restored, the way a server restart does it. */
  function restarted(party: PartyState): PartyState {
    const file = JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: snapshotBody(party) }));
    expect(JSON.stringify(file)).not.toMatch(/swap/i);
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    gameEngine.restoreParty(parsed.party);
    return parsed.party;
  }

  it("another viewer's count for the swapper survives a restart unchanged, and the next call updates it", () => {
    const saved = gameAt({ ann: IDENTITY, bob: NO_LINES, cat: NO_LINES }, 'bob');
    const before = { bob: linesOf(saved, 'bob'), cat: linesOf(saved, 'cat') };
    // Down from 4 lines to 3, privately; then the server restarts.
    gameEngine.swapOwnCells(saved, HOLDER, 0, 15);
    const party = restarted(saved);

    expect(party.players.get(HOLDER)!.layout[0]).toBe(16);
    expect(linesOf(party, 'bob')).toBe(before.bob);
    expect(linesOf(party, 'cat')).toBe(before.cat);
    expect(linesOf(party, 'bob')).toBe(4);
    expect(hintViewOf(party, 'bob').players.find((p) => p.userId === HOLDER)!.linesCompleted).toBe(4);
    // The holder still sees their own board's count.
    expect(linesOf(party, HOLDER)).toBe(3);

    gameEngine.callNumber(party.roomCode, 'bob', 23);
    expect(linesOf(party, 'bob')).toBe(3);
  });

  it('a winning swap stays hidden across a restart too', () => {
    const saved = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(saved, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    const party = restarted(saved);
    expect(party.status).toBe('in_progress');
    expect(linesOf(party, 'bob')).toBe(4);
  });

  it('a game saved after a winning swap restores in progress, and the next call ends it', () => {
    const saved = gameAt({ ann: IDENTITY, bob: NO_LINES }, 'bob');
    gameEngine.swapOwnCells(saved, HOLDER, WIN_SWAP.a, WIN_SWAP.b);
    const file = JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: snapshotBody(saved) }));
    expect(JSON.stringify(file)).not.toMatch(/swap/i);
    gameEngine.stopAllTimers();
    partyStore.clear();

    const parsed = parseRoomSnapshot(file, saved.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    const party = parsed.party;
    gameEngine.restoreParty(party);
    expect(party.status).toBe('in_progress');
    expect(party.players.get(HOLDER)!.layout[WIN_SWAP.a]).toBe(25);
    // Swaps are memory-only: the restored game has no log.
    expect('yourSwapLog' in gameEngine.toPublicState(party, HOLDER)).toBe(false);

    gameEngine.callNumber(party.roomCode, 'bob', 16);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds).toEqual([HOLDER]);
  });
});
