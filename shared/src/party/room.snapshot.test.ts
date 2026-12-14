import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from './party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';
import { MAX_SERIES_SCORES, recordSeriesGame } from './series';
import { PartyState } from '../types';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...IDENTITY].reverse();

function startedParty(): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
  gameEngine.joinParty(party.roomCode, 'cat', 'Cat', 'player');
  gameEngine.setLayout(party.roomCode, 'ann', IDENTITY);
  gameEngine.setLayout(party.roomCode, 'bob', REVERSED);
  gameEngine.setLayout(party.roomCode, 'cat', IDENTITY);
  for (const id of ['ann', 'bob', 'cat']) gameEngine.setReady(party.roomCode, id);
  gameEngine.startGame(party.roomCode, 'ann');
  for (const n of [1, 2, 3]) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  return party;
}

/** A JSON round trip, the way the file goes to disk and back. */
function fileFor(party: PartyState, savedAt = 1_000): unknown {
  return JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt, room: snapshotBody(party) }));
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  gameEngine.stopAllTimers();
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
  vi.useRealTimers();
});

describe('room snapshot: serialize', () => {
  it('keeps game state and leaves out presence', () => {
    const party = startedParty();
    const body = snapshotBody(party);
    expect(body.players.map((p) => p.userId)).toEqual(['ann', 'bob', 'cat']);
    expect(body.calledNumbers).toEqual([1, 2, 3]);
    expect(body.calls).toHaveLength(3);
    expect(body.turnOrder).toEqual(party.turnOrder);
    const json = JSON.stringify(body);
    for (const key of ['connected', 'lastSeenAt', 'disconnectedAt', 'token', 'socket']) {
      expect(json).not.toContain(key);
    }
  });

  it('is a copy: later changes to the party do not leak into it', () => {
    const party = startedParty();
    const body = snapshotBody(party);
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], 4);
    expect(body.calledNumbers).toEqual([1, 2, 3]);
  });
});

describe('room snapshot: parse and validate', () => {
  it('round-trips a game in progress, with everyone offline', () => {
    const party = startedParty();
    party.players.get('bob')!.away = true;
    const parsed = parseRoomSnapshot(fileFor(party, 5_000), party.roomCode, 9_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const restored = parsed.party;
    expect(parsed.savedAt).toBe(5_000);
    expect(restored.roomCode).toBe(party.roomCode);
    expect(restored.status).toBe('in_progress');
    expect(restored.adminUserId).toBe('ann');
    expect(restored.turnOrder).toEqual(party.turnOrder);
    expect(restored.currentTurnIndex).toBe(party.currentTurnIndex);
    expect(restored.calledNumbers).toEqual([1, 2, 3]);
    expect(restored.calls).toEqual(party.calls);
    expect([...restored.players.keys()]).toEqual(['ann', 'bob', 'cat']);
    expect(restored.players.get('bob')!.layout).toEqual(REVERSED);
    expect(restored.players.get('bob')!.away).toBe(true);
    for (const p of restored.players.values()) {
      expect(p.connected).toBe(false);
      expect(p.lastSeenAt).toBe(9_000);
    }
  });

  it('round-trips setup and finished rooms', () => {
    const setup = gameEngine.createParty('dan', 'Dan', 'player', 4);
    gameEngine.joinParty(setup.roomCode, 'eve', 'Eve', 'player');
    gameEngine.setLayout(setup.roomCode, 'eve', IDENTITY);
    gameEngine.setReady(setup.roomCode, 'eve');
    const parsedSetup = parseRoomSnapshot(fileFor(setup), setup.roomCode);
    expect(parsedSetup.ok && parsedSetup.party.maxPlayers).toBe(4);
    expect(parsedSetup.ok && parsedSetup.party.players.get('eve')!.ready).toBe(true);

    const finished = startedParty();
    gameEngine.quitGame(finished.roomCode, 'bob');
    gameEngine.quitGame(finished.roomCode, 'cat');
    expect(finished.status).toBe('finished');
    const parsedFinished = parseRoomSnapshot(fileFor(finished), finished.roomCode);
    expect(parsedFinished.ok && parsedFinished.party.winnerUserIds).toEqual(['ann']);
  });

  it("keeps each seat's public line count as saved: the one from the last call", () => {
    const party = startedParty();
    const file = fileFor(party) as { room: { players: Record<string, unknown>[] } };
    expect(file.room.players.map((p) => p.linesCompleted)).toEqual([0, 0, 0]);
    // A board changed since the last call (a God mode swap): the saved count stands.
    file.room.players[0].linesCompleted = 2;
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok && parsed.party.players.get('ann')!.linesCompleted).toBe(2);
  });

  it('recomputes lines from the boards for a file from before they were saved', () => {
    const party = startedParty();
    for (const n of [4, 5]) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    const file = fileFor(party) as { room: { players: Record<string, unknown>[] } };
    for (const p of file.room.players) delete p.linesCompleted;
    const parsed = parseRoomSnapshot(file, party.roomCode);
    // Every board has the line 1-5 (Bob's, REVERSED, at the bottom).
    expect(parsed.ok && [...parsed.party.players.values()].map((p) => p.linesCompleted)).toEqual([1, 1, 1]);
  });

  it('a room in setup has no lines, whatever the file says', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    const file = fileFor(party) as { room: { players: Record<string, unknown>[] } };
    file.room.players[0].linesCompleted = 3;
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok && parsed.party.players.get('ann')!.linesCompleted).toBe(0);
  });

  const mutations: [string, (room: Record<string, any>) => void][] = [
    ['an unknown status', (r) => (r.status = 'paused')],
    ['a bad room code', (r) => (r.roomCode = '../x')],
    ['too many players', (r) => (r.maxPlayers = 2)],
    ['duplicate players', (r) => (r.players[1].userId = r.players[0].userId)],
    ['a host not in the room', (r) => (r.adminUserId = 'zed')],
    ['a board number out of range', (r) => (r.players[0].layout[0] = 26)],
    ['a repeated board number', (r) => (r.players[0].layout[1] = r.players[0].layout[0])],
    ['a short board', (r) => r.players[0].layout.pop()],
    ['a turn out of range', (r) => (r.currentTurnIndex = 3)],
    ['a stranger in the turn order', (r) => (r.turnOrder[0] = 'zed')],
    ['a repeated call', (r) => (r.calledNumbers[1] = r.calledNumbers[0])],
    ['calls out of step with calledNumbers', (r) => r.calls.pop()],
    ['a string where a boolean goes', (r) => (r.players[0].ready = 'yes')],
    ['an unknown role', (r) => (r.players[0].role = 'root')],
    ['winners while still playing', (r) => (r.winnerUserIds = ['ann'])],
    ['a negative line count', (r) => (r.players[0].linesCompleted = -1)],
    ['more lines than a board has', (r) => (r.players[0].linesCompleted = 13)],
    ['a line count that is not a whole number', (r) => (r.players[0].linesCompleted = 1.5)],
    ['a missing players list', (r) => delete r.players],
  ];
  it.each(mutations)('rejects %s', (_label, mutate) => {
    const party = startedParty();
    const file = fileFor(party) as { room: Record<string, unknown> };
    mutate(file.room);
    const parsed = parseRoomSnapshot(file, file.room.roomCode as string);
    expect(parsed.ok).toBe(false);
  });

  it('rejects junk, other versions and a file named for another room', () => {
    const party = startedParty();
    expect(parseRoomSnapshot(null).ok).toBe(false);
    expect(parseRoomSnapshot('hello').ok).toBe(false);
    expect(parseRoomSnapshot({ ...(fileFor(party) as object), version: 2 }).ok).toBe(false);
    expect(parseRoomSnapshot({ ...(fileFor(party) as object), savedAt: 'now' }).ok).toBe(false);
    expect(parseRoomSnapshot(fileFor(party), 'ZZZZ').ok).toBe(false);
  });
});

describe('room snapshot: guest seats', () => {
  const GUEST = 'guest-0b6c3c56-8f0e-4c4f-9c51-2d7b0c1f4a11';

  function withGuest(): PartyState {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    gameEngine.joinParty(party.roomCode, GUEST, 'Visitor', 'player', { guest: true });
    return party;
  }

  type Raw = { room: { adminUserId: string; players: Array<Record<string, unknown>> } };

  it('round-trips a guest seat with its guest flag', () => {
    const party = withGuest();
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.players.get(GUEST)!.guest).toBe(true);
    expect(parsed.party.players.get('ann')!.guest).toBe(false);
  });

  it('reads a file from before guests existed (no guest field) as all accounts', () => {
    const party = startedParty();
    const file = fileFor(party) as Raw;
    for (const p of file.room.players) delete p.guest;
    const parsed = parseRoomSnapshot(file, party.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect([...parsed.party.players.values()].every((p) => p.guest === false)).toBe(true);
  });

  it('rejects a guest flag that does not match the id, either way', () => {
    const party = withGuest();
    const unflagged = fileFor(party) as Raw;
    unflagged.room.players.find((p) => p.userId === GUEST)!.guest = false;
    expect(parseRoomSnapshot(unflagged, party.roomCode, 2_000).ok).toBe(false);
    const flagged = fileFor(party) as Raw;
    flagged.room.players.find((p) => p.userId === 'ann')!.guest = true;
    expect(parseRoomSnapshot(flagged, party.roomCode, 2_000).ok).toBe(false);
    const junk = fileFor(party) as Raw;
    junk.room.players.find((p) => p.userId === GUEST)!.guest = 'yes';
    expect(parseRoomSnapshot(junk, party.roomCode, 2_000).ok).toBe(false);
  });

  it('rejects a guest host and a guest with an admin role', () => {
    const party = withGuest();
    const guestHost = fileFor(party) as Raw;
    guestHost.room.adminUserId = GUEST;
    expect(parseRoomSnapshot(guestHost, party.roomCode, 2_000).ok).toBe(false);
    const guestAdmin = fileFor(party) as Raw;
    guestAdmin.room.players.find((p) => p.userId === GUEST)!.role = 'admin';
    expect(parseRoomSnapshot(guestAdmin, party.roomCode, 2_000).ok).toBe(false);
  });
});

describe('room snapshot: restore into the engine', () => {
  const restore = (party: PartyState): PartyState => {
    const file = fileFor(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    gameEngine.restoreParty(parsed.party);
    return parsed.party;
  };

  it('pauses a game until someone reconnects, then gives the current player a fresh turn window', () => {
    configureTiming({ turnTimeoutMs: 10_000, restoreGraceMs: 60_000, abandonedGameMs: 300_000 });
    const party = restore(startedParty());
    const view = gameEngine.toPublicState(party, 'ann');
    expect(view.turnEndsAt).toBeNull();
    expect(view.players.every((p) => !p.connected && !p.away)).toBe(true);

    // Nobody back: no auto-calls, however long it takes.
    vi.advanceTimersByTime(59_000);
    expect(party.calledNumbers).toEqual([1, 2, 3]);

    gameEngine.heartbeat(undefined, 'ann');
    const deadline = gameEngine.toPublicState(party, 'ann').turnEndsAt;
    expect(deadline).toBe(Date.now() + 10_000);
  });

  it('marks players who never came back away once the restore grace runs out, and auto-calls their turns', () => {
    configureTiming({ turnTimeoutMs: 1_000_000, restoreGraceMs: 60_000, awayTurnDelayMs: 1_500, abandonedGameMs: 300_000 });
    const party = restore(startedParty());
    // The player up next never comes back; the other two do.
    const absent = party.turnOrder[(party.currentTurnIndex + 1) % party.turnOrder.length];
    for (const id of party.turnOrder) if (id !== absent) gameEngine.heartbeat(undefined, id);
    vi.advanceTimersByTime(59_000);
    expect(party.players.get(absent)!.away).toBe(false);
    vi.advanceTimersByTime(1_001);
    expect(party.players.get(absent)!.away).toBe(true);
    expect(party.calls).toHaveLength(3);
    // The current player calls; the turn passes to the away player and is auto-called after 1.5s.
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], 4);
    vi.advanceTimersByTime(1_499);
    expect(party.calls).toHaveLength(4);
    vi.advanceTimersByTime(2);
    expect(party.calls[4]).toMatchObject({ byUserId: absent, auto: true });
  });

  it('removes setup players who do not come back, and closes the room once nobody is left', () => {
    configureTiming({ restoreGraceMs: 60_000 });
    const setup = gameEngine.createParty('dan', 'Dan', 'player');
    gameEngine.joinParty(setup.roomCode, 'eve', 'Eve', 'player');
    const party = restore(setup);
    expect(partyStore.get(party.roomCode)).toBe(party);
    vi.advanceTimersByTime(60_001);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('keeps players who were already away as away, with their turns still owed', () => {
    const source = startedParty();
    source.players.get('cat')!.away = true;
    const party = restore(source);
    expect(party.players.get('cat')!.away).toBe(true);
    gameEngine.heartbeat(undefined, 'cat');
    expect(party.players.get('cat')!.away).toBe(false);
    expect(party.players.get('cat')!.connected).toBe(true);
  });
});

describe('room snapshot: party follow-ups (kicked guests, host-less rooms, idle clock)', () => {
  const GUEST = 'guest-0b6c3c56-8f0e-4c4f-9c51-2d7b0c1f4a11';
  const KICKED = 'guest-11111111-2222-4333-8444-555555555555';
  const KEY = 'a'.repeat(32);

  type Raw = { room: Record<string, any> & { players: Array<Record<string, unknown>> } };

  function hostLessGame(): PartyState {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    gameEngine.joinParty(party.roomCode, GUEST, 'Visitor', 'player', { guest: true, deviceKey: KEY });
    gameEngine.joinParty(party.roomCode, 'guest-22222222-3333-4444-8555-666666666666', 'Other', 'player', { guest: true });
    for (const id of party.players.keys()) {
      gameEngine.setLayout(party.roomCode, id, IDENTITY);
      gameEngine.setReady(party.roomCode, id);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    gameEngine.quitGame(party.roomCode, 'ann');
    return party;
  }

  it('round-trips hostLeft, the kicked lists, device keys and the idle clock', () => {
    const party = hostLessGame();
    party.kickedGuests.guestIds.add(KICKED);
    party.kickedGuests.deviceKeys.add('b'.repeat(32));
    party.lastHumanActivityAt = 12_345;
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.hostLeft).toBe(true);
    expect(parsed.party.adminUserId).toBe('');
    expect([...parsed.party.kickedGuests.guestIds]).toEqual([KICKED]);
    expect([...parsed.party.kickedGuests.deviceKeys]).toEqual(['b'.repeat(32)]);
    expect(parsed.party.players.get(GUEST)!.deviceKey).toBe(KEY);
    expect(parsed.party.lastHumanActivityAt).toBe(12_345);
  });

  it('reads older files without the new fields', () => {
    const party = startedParty();
    const file = fileFor(party) as Raw;
    delete file.room.hostLeft;
    delete file.room.kickedGuests;
    delete file.room.lastHumanActivityAt;
    for (const p of file.room.players) delete p.deviceKey;
    const parsed = parseRoomSnapshot(file, party.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.hostLeft).toBe(false);
    expect(parsed.party.kickedGuests.guestIds.size).toBe(0);
    expect(parsed.party.lastHumanActivityAt).toBe(2_000);
  });

  it('rejects a host-less room with a host, a host-less setup room, and a host-ful room with no host', () => {
    const party = hostLessGame();
    const withHost = fileFor(party) as Raw;
    withHost.room.adminUserId = 'ann';
    expect(parseRoomSnapshot(withHost, party.roomCode, 2_000).ok).toBe(false);
    const setup = fileFor(party) as Raw;
    setup.room.status = 'setup';
    expect(parseRoomSnapshot(setup, party.roomCode, 2_000).ok).toBe(false);
    const noHost = fileFor(party) as Raw;
    noHost.room.hostLeft = false;
    expect(parseRoomSnapshot(noHost, party.roomCode, 2_000).ok).toBe(false);
  });

  it('rejects bad kicked lists and device keys', () => {
    const party = hostLessGame();
    const account = fileFor(party) as Raw;
    account.room.kickedGuests.guestIds = ['bob'];
    expect(parseRoomSnapshot(account, party.roomCode, 2_000).ok).toBe(false);
    const badKey = fileFor(party) as Raw;
    badKey.room.kickedGuests.deviceKeys = ['raw-device-id'];
    expect(parseRoomSnapshot(badKey, party.roomCode, 2_000).ok).toBe(false);
    const tooMany = fileFor(party) as Raw;
    tooMany.room.kickedGuests.deviceKeys = Array.from({ length: 201 }, (_, i) => i.toString(16).padStart(32, '0'));
    expect(parseRoomSnapshot(tooMany, party.roomCode, 2_000).ok).toBe(false);
    const accountKey = fileFor(party) as Raw;
    accountKey.room.players.find((p) => p.userId === 'ann')!.deviceKey = KEY;
    expect(parseRoomSnapshot(accountKey, party.roomCode, 2_000).ok).toBe(false);
    const clock = fileFor(party) as Raw;
    clock.room.lastHumanActivityAt = 'soon';
    expect(parseRoomSnapshot(clock, party.roomCode, 2_000).ok).toBe(false);
  });

  it('a room never remembers more kicked guests than a snapshot can hold', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    for (let i = 0; i < 205; i++) {
      const id = `guest-${i.toString(16).padStart(8, '0')}-2222-4333-8444-555555555555`;
      gameEngine.joinParty(party.roomCode, id, `Visitor ${i}`, 'player', { guest: true, deviceKey: i.toString(16).padStart(32, '0') });
      gameEngine.kickPlayer(party.roomCode, 'ann', id);
    }
    expect(party.kickedGuests.guestIds.size).toBe(200);
    expect(party.kickedGuests.deviceKeys.size).toBe(200);
    expect(parseRoomSnapshot(fileFor(party), party.roomCode, 2_000).ok).toBe(true);
  });
});

describe('room snapshot: room settings', () => {
  function setupRoom(): PartyState {
    const party = gameEngine.createParty('dan', 'Dan', 'admin');
    gameEngine.joinParty(party.roomCode, 'eve', 'Eve', 'player');
    return party;
  }

  it('round-trips the settings of a room in setup and of a game in progress', () => {
    const setup = setupRoom();
    gameEngine.updateSettings(setup.roomCode, 'dan', { turnSeconds: 15, botSpeed: 'fast' });
    expect(snapshotBody(setup).settings).toEqual({ turnSeconds: 15, botSpeed: 'fast', hints: 'off' });
    const parsed = parseRoomSnapshot(fileFor(setup), setup.roomCode);
    expect(parsed.ok && parsed.party.settings).toEqual({ turnSeconds: 15, botSpeed: 'fast', hints: 'off' });

    const started = startedParty();
    started.settings = { turnSeconds: 90, botSpeed: 'relaxed', hints: 'off' };
    const parsedStarted = parseRoomSnapshot(fileFor(started), started.roomCode);
    expect(parsedStarted.ok && parsedStarted.party.settings).toEqual({ turnSeconds: 90, botSpeed: 'relaxed', hints: 'off' });
  });

  it('reads a file from before settings existed with the defaults', () => {
    const party = setupRoom();
    const file = fileFor(party) as { room: Record<string, unknown> };
    delete file.room.settings;
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok && parsed.party.settings).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
  });

  it('fills a missing field with its default', () => {
    const party = setupRoom();
    const file = fileFor(party) as { room: Record<string, unknown> };
    file.room.settings = { turnSeconds: 60 };
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok && parsed.party.settings).toEqual({ turnSeconds: 60, botSpeed: 'normal', hints: 'off' });
  });

  it('rejects unknown values', () => {
    const party = setupRoom();
    for (const settings of [{ turnSeconds: 45 }, { turnSeconds: '30' }, { botSpeed: 'warp' }, 'fast', [30], null]) {
      const file = fileFor(party) as { room: Record<string, unknown> };
      file.room.settings = settings;
      expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
    }
  });

  it('a restored game uses its turn limit', () => {
    const party = startedParty();
    party.settings = { turnSeconds: 15, botSpeed: 'normal', hints: 'off' };
    const file = fileFor(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, undefined, Date.now());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    gameEngine.restoreParty(parsed.party);
    const restored = parsed.party;
    gameEngine.heartbeat(restored.roomCode, 'ann');
    gameEngine.heartbeat(restored.roomCode, 'bob');
    gameEngine.heartbeat(restored.roomCode, 'cat');
    const turnEndsAt = gameEngine.toPublicState(restored, 'ann').turnEndsAt;
    expect(turnEndsAt).not.toBeNull();
    expect(turnEndsAt! - Date.now()).toBe(15_000);
  });
});

describe('room snapshot: series', () => {
  const WINS = Array.from({ length: 25 }, (_, i) => i + 1);
  const LOSES = (() => {
    const blockers = new Map([[0, 22], [6, 23], [18, 24], [24, 25]]);
    let next = 1;
    return Array.from({ length: 25 }, (_, i) => blockers.get(i) ?? next++);
  })();

  /** Dan hosts Eve in a best of 3; Dan wins the first game. Back in setup. */
  function seriesRoom(): PartyState {
    const party = gameEngine.createParty('dan', 'Dan', 'admin');
    gameEngine.joinParty(party.roomCode, 'eve', 'Eve', 'player');
    gameEngine.updateSettings(party.roomCode, 'dan', { series: 'bo3' });
    gameEngine.setLayout(party.roomCode, 'dan', WINS);
    gameEngine.setLayout(party.roomCode, 'eve', LOSES);
    for (const id of ['dan', 'eve']) gameEngine.setReady(party.roomCode, id);
    gameEngine.startGame(party.roomCode, 'dan');
    for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    gameEngine.restartGame(party.roomCode, 'dan');
    return party;
  }

  type File = { room: { series?: Record<string, unknown> } & Record<string, unknown> };

  it('keeps the score across a restart, including people who left', () => {
    const party = seriesRoom();
    gameEngine.leaveParty(party.roomCode, 'eve');
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.series).toEqual(party.series);
    const table = gameEngine.toPublicState(parsed.party, 'dan').series!;
    expect(table.scores.map((s) => [s.userId, s.points, s.left])).toEqual([['dan', 1, false], ['eve', 0, true]]);
  });

  it('keeps a won series and its champions', () => {
    const party = seriesRoom();
    party.series!.scores[0].points = 2;
    party.series!.games = 2;
    party.series!.championUserIds = ['dan'];
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok && parsed.party.series?.championUserIds).toEqual(['dan']);
  });

  it('restores a room whose series met more than the table holds', () => {
    const party = seriesRoom();
    const seated = [party.players.get('dan')!, party.players.get('eve')!];
    // 70 drop-ins who each win a game and leave on 1 point, below the target.
    for (let i = 0; i < 70; i++) {
      const leaver = { ...seated[1], userId: `drop-${i}`, displayName: `Drop ${i}` };
      recordSeriesGame(party.series!, [...seated, leaver], [leaver.userId]);
    }
    expect(party.series!.scores.length).toBeLessThanOrEqual(MAX_SERIES_SCORES);
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.series).toEqual(party.series);
    expect(parsed.party.series!.scores.map((s) => s.userId)).toEqual(expect.arrayContaining(['dan', 'eve']));
  });

  it('writes nothing when series play is off, and reads a file without it as off', () => {
    const party = gameEngine.createParty('dan', 'Dan', 'admin');
    expect('series' in snapshotBody(party)).toBe(false);
    const parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok && (parsed.party.series ?? null)).toBeNull();
  });

  it('rejects a series that does not add up', () => {
    const party = seriesRoom();
    const bad: ((s: Record<string, unknown>) => void)[] = [
      (s) => (s.bestOf = 4),
      (s) => (s.games = -1),
      (s) => (s.scores = 'x'),
      (s) => ((s.scores as Record<string, unknown>[])[0].points = 5),
      (s) => ((s.scores as Record<string, unknown>[])[0].guest = true),
      (s) => ((s.scores as Record<string, unknown>[])[1].userId = 'dan'),
      (s) => (s.championUserIds = ['eve']),
      (s) => (s.championUserIds = ['nobody']),
      (s) => {
        // Dan at the target but not crowned.
        (s.scores as Record<string, unknown>[])[0].points = 2;
        s.games = 2;
      },
    ];
    for (const change of bad) {
      const file = fileFor(party) as File;
      change(file.room.series!);
      expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
    }
    const file = fileFor(party) as File;
    (file.room as Record<string, unknown>).series = null;
    expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
  });
});

describe('room snapshot: teams', () => {
  const WINS = Array.from({ length: 25 }, (_, i) => i + 1);
  const LOSES = (() => {
    const blockers = new Map([[0, 22], [6, 23], [18, 24], [24, 25]]);
    let next = 1;
    return Array.from({ length: 25 }, (_, i) => blockers.get(i) ?? next++);
  })();

  /** Dan hosts Eve, Fay and Gus with teams on: Dan and Fay Red, Eve and Gus Blue. */
  function teamsRoom(): PartyState {
    const party = gameEngine.createParty('dan', 'Dan', 'admin');
    for (const [id, name] of [['eve', 'Eve'], ['fay', 'Fay'], ['gus', 'Gus']]) gameEngine.joinParty(party.roomCode, id, name, 'player');
    gameEngine.updateSettings(party.roomCode, 'dan', { teams: 'on' });
    return party;
  }

  function play(party: PartyState, winner: string): void {
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, p.userId === winner ? WINS : LOSES);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'dan');
    for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
  }

  type File = { room: Record<string, unknown> & { players: Record<string, unknown>[] } };

  it('round-trips teams in setup, in a game and on the results screen', () => {
    const party = teamsRoom();
    let parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok && parsed.party.teams).toBe(true);
    expect(parsed.ok && [...parsed.party.players.values()].map((p) => p.team)).toEqual(['red', 'blue', 'red', 'blue']);

    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, p.userId === 'fay' ? WINS : LOSES);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'dan');
    parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.turnOrder).toEqual(party.turnOrder);
    expect(gameEngine.toPublicState(parsed.party, 'dan').yourTeammates?.map((t) => t.userId)).toEqual(['fay']);

    for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    parsed = parseRoomSnapshot(fileFor(party), party.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.winnerUserIds).toEqual(['dan', 'fay']);
    expect(parsed.party.finisherUserIds).toEqual(['fay']);
    expect(gameEngine.toPublicState(parsed.party, 'eve').finisherUserIds).toEqual(['fay']);
  });

  it('writes nothing for teams when they are off, and reads an older file (no teams, no finishers) as off', () => {
    const party = gameEngine.createParty('dan', 'Dan', 'admin');
    gameEngine.joinParty(party.roomCode, 'eve', 'Eve', 'player');
    const body = snapshotBody(party);
    expect('teams' in body).toBe(false);
    expect(body.players.some((p) => 'team' in p)).toBe(false);
    play(party, 'dan');
    const file = fileFor(party) as File;
    delete file.room['finisherUserIds'];
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.teams).toBeUndefined();
    const state = gameEngine.toPublicState(parsed.party, 'dan');
    expect(state.teams).toBe(false);
    expect(state.players.map((p) => p.team)).toEqual([null, null]);
    // A finished game from before finishers were saved: the winners finished.
    expect(state.finisherUserIds).toEqual(['dan']);
  });

  it('rejects teams that do not add up', () => {
    const party = teamsRoom();
    play(party, 'eve');
    const bad: ((f: File) => void)[] = [
      (f) => (f.room['teams'] = 'yes'),
      (f) => (f.room['teams'] = false),
      (f) => delete f.room.players[1]['team'],
      (f) => (f.room.players[0]['team'] = 'green'),
      (f) => {
        delete f.room['teams'];
      },
      (f) => (f.room['finisherUserIds'] = ['nobody']),
      (f) => (f.room['finisherUserIds'] = ['dan']),
      (f) => (f.room['finisherUserIds'] = 'eve'),
    ];
    for (const change of bad) {
      const file = fileFor(party) as File;
      change(file);
      expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
    }
    expect(parseRoomSnapshot(fileFor(party), party.roomCode).ok).toBe(true);
  });

  it('rejects finishers in a game that has not finished', () => {
    const party = teamsRoom();
    const file = fileFor(party) as File;
    file.room['finisherUserIds'] = [];
    expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
  });

  /** A teams game in progress after `calls` calls: Dan, Eve, Fay and Gus all on losing boards. */
  function teamsGame(calls: number): PartyState {
    const party = teamsRoom();
    for (const p of party.players.values()) {
      gameEngine.setLayout(party.roomCode, p.userId, p.userId === 'eve' ? [...LOSES].reverse() : LOSES);
      gameEngine.setReady(party.roomCode, p.userId);
    }
    gameEngine.startGame(party.roomCode, 'dan');
    for (let n = 1; n <= calls; n++) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    return party;
  }

  /** `party` written to disk and restored into the engine, the way a server restart does it. */
  function restarted(party: PartyState): PartyState {
    const file = fileFor(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    gameEngine.restoreParty(parsed.party);
    return parsed.party;
  }

  const teammateBoard = (party: PartyState, viewer: string) => gameEngine.toPublicState(party, viewer).yourTeammates;

  it('a God mode swap since the last call stays hidden from teammates across a restart, until the next call', () => {
    const saved = teamsGame(2);
    const atLastCall = [...saved.players.get('dan')!.layout];
    gameEngine.swapOwnCells(saved, 'dan', 0, 24);
    gameEngine.swapOwnCells(saved, 'dan', 1, 2);
    const swapped = [...saved.players.get('dan')!.layout];

    const party = restarted(saved);
    expect(party.players.get('dan')!.layout).toEqual(swapped);
    expect(teammateBoard(party, 'fay')).toEqual([{ userId: 'dan', layout: atLastCall }]);
    // Dan still has his own board.
    expect(gameEngine.toPublicState(party, 'dan').yourLayout).toEqual(swapped);

    // Another swap after the restart stays hidden too.
    gameEngine.swapOwnCells(party, 'dan', 3, 4);
    expect(teammateBoard(party, 'fay')).toEqual([{ userId: 'dan', layout: atLastCall }]);

    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], 3);
    expect(teammateBoard(party, 'fay')).toEqual([{ userId: 'dan', layout: party.players.get('dan')!.layout }]);
  });

  it('any number of swaps between calls is saved as a handful and still hidden after a restart', () => {
    const saved = teamsGame(2);
    const atLastCall = [...saved.players.get('dan')!.layout];
    // 300 swaps, as a God mode holder could make over a long wait.
    for (let k = 0; k < 300; k++) gameEngine.swapOwnCells(saved, 'dan', k % 25, (k + 1 + (k % 7)) % 25);
    const written = snapshotBody(saved).players[0].pendingSwaps!;
    expect(written.length).toBeLessThan(25);
    const party = restarted(saved);
    expect(teammateBoard(party, 'fay')).toEqual([{ userId: 'dan', layout: atLastCall }]);
    expect(party.players.get('dan')!.layout).toEqual(saved.players.get('dan')!.layout);
  });

  it('a 6x6 teams game: a swap since the last call stays hidden across a restart', () => {
    const party0 = teamsRoom();
    gameEngine.updateSettings(party0.roomCode, 'dan', { boardSize: 6 });
    const six = Array.from({ length: 36 }, (_, i) => i + 1);
    for (const p of party0.players.values()) {
      gameEngine.setLayout(party0.roomCode, p.userId, p.userId === 'eve' ? [...six].reverse() : [...six]);
      gameEngine.setReady(party0.roomCode, p.userId);
    }
    gameEngine.startGame(party0.roomCode, 'dan');
    for (let n = 1; n <= 2; n++) gameEngine.callNumber(party0.roomCode, party0.turnOrder[party0.currentTurnIndex], n);
    gameEngine.swapOwnCells(party0, 'dan', 0, 35);
    gameEngine.swapOwnCells(party0, 'dan', 30, 5);
    expect(snapshotBody(party0).players[0].pendingSwaps).toEqual([
      { a: 0, b: 35, afterCalls: 2 },
      { a: 5, b: 30, afterCalls: 2 },
    ]);
    const swapped = [...party0.players.get('dan')!.layout];
    const party = restarted(party0);
    expect(teammateBoard(party, 'fay')).toEqual([{ userId: 'dan', layout: six }]);
    expect(party.players.get('dan')!.layout).toEqual(swapped);
  });

  it('a swap made before the first call stays hidden across a restart too', () => {
    const saved = teamsGame(0);
    const atStart = [...saved.players.get('fay')!.layout];
    gameEngine.swapOwnCells(saved, 'fay', 5, 6);
    const party = restarted(saved);
    expect(teammateBoard(party, 'dan')).toEqual([{ userId: 'fay', layout: atStart }]);
  });

  it('writes only the swaps since the last call, only in a teams game, and nothing once a call shows them', () => {
    const party = teamsGame(1);
    gameEngine.swapOwnCells(party, 'dan', 0, 24);
    const pendingOf = (p: PartyState) => snapshotBody(p).players.map((s) => s.pendingSwaps);
    expect(pendingOf(party)).toEqual([[{ a: 0, b: 24, afterCalls: 1 }], undefined, undefined, undefined]);
    gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], 2);
    expect(pendingOf(party)).toEqual([undefined, undefined, undefined, undefined]);

    // Outside teams nobody sees another board, so swaps are never written.
    const plain = startedParty();
    gameEngine.swapOwnCells(plain, 'ann', 0, 24);
    expect(JSON.stringify(snapshotBody(plain))).not.toMatch(/swap/i);
  });

  it('reads a teams file from before swaps were saved: teammates see the board as saved', () => {
    const saved = teamsGame(1);
    gameEngine.swapOwnCells(saved, 'dan', 0, 24);
    const file = fileFor(saved) as File;
    for (const p of file.room.players) delete p['pendingSwaps'];
    gameEngine.stopAllTimers();
    partyStore.clear();
    const parsed = parseRoomSnapshot(file, saved.roomCode);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    gameEngine.restoreParty(parsed.party);
    expect(teammateBoard(parsed.party, 'fay')).toEqual([{ userId: 'dan', layout: saved.players.get('dan')!.layout }]);
  });

  it('rejects saved swaps that do not fit the board or the calls', () => {
    const party = teamsGame(2);
    gameEngine.swapOwnCells(party, 'dan', 0, 24);
    const bad: ((f: File) => void)[] = [
      (f) => (f.room.players[0]['pendingSwaps'] = 'yes'),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 0, b: 25, afterCalls: 2 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: -1, b: 3, afterCalls: 2 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 3, b: 3, afterCalls: 2 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 0, b: 1.5, afterCalls: 2 }]),
      // Only swaps since the last call are saved.
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 0, b: 1, afterCalls: 1 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 0, b: 1, afterCalls: 3 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = [{ a: 0, b: 1 }]),
      (f) => (f.room.players[0]['pendingSwaps'] = Array.from({ length: 1000 }, () => ({ a: 0, b: 1, afterCalls: 2 }))),
    ];
    for (const change of bad) {
      const file = fileFor(party) as File;
      change(file);
      expect(parseRoomSnapshot(file, party.roomCode).ok).toBe(false);
    }
    expect(parseRoomSnapshot(fileFor(party), party.roomCode).ok).toBe(true);
  });

  it('a room in setup keeps no swaps, whatever the file says', () => {
    const party = teamsRoom();
    const file = fileFor(party) as File;
    file.room.players[0]['pendingSwaps'] = [{ a: 0, b: 1, afterCalls: 0 }];
    const parsed = parseRoomSnapshot(file, party.roomCode);
    expect(parsed.ok && parsed.party.players.get('dan')!.layoutHistory).toBeUndefined();
  });
});
