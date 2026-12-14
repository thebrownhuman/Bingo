import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn(), byId: vi.fn(), all: vi.fn(() => []), hasGodMode: () => false },
}));

import { DAILY_LOCKED_ERROR, DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from '../party/room.snapshot';
import { userStore } from '../db/userStore';
import { BotService } from '../bot/bot.service';
import { newGuestId } from '../guest/guest.identity';
import { PartyState, User } from '../types';
import { dailyStore } from './daily.store';
import { dailyBoard, dailyStatus, dailyStreak, friendIds, installDailyHooks, startDaily } from './daily.service';
import { dailyPlan } from './daily.seed';
import { HINT_OFF_ERROR, requestHint } from '../hints/hints';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
// 12:00 IST on Sunday 13 Dec 2026, Daily #1.
const NOON_IST = Date.parse('2026-12-13T06:30:00Z');
const DAY = '2026-12-13';

let bots: BotService | null = null;
let unhook: (() => void) | null = null;
let dir: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON_IST);
  vi.mocked(userStore.recordGame).mockReset();
  vi.mocked(userStore.byId).mockReset();
  vi.mocked(userStore.all).mockReset().mockReturnValue([]);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-daily-svc-'));
  dailyStore.resetForTests(path.join(dir, 'daily.json'));
  bots = new BotService({ thinkMs: [50, 50], seed: 7, log: () => {} });
  unhook = installDailyHooks();
});

afterEach(async () => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  bots?.shutdown();
  bots = null;
  unhook?.();
  configureTiming(DEFAULT_TIMING);
  gameEngine.stopAllTimers();
  vi.clearAllTimers();
  vi.useRealTimers();
  await dailyStore.flush();
  dailyStore.resetForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function tick(ms = 100): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

const account = (userId = 'u1', displayName = 'Asha') => ({ userId, displayName, role: 'player' as const, guest: false });

/** Arranges, readies, starts and plays to the end: the player always calls the lowest number left. Returns the calls. */
async function play(party: PartyState, playerId: string, opts: { quitAfter?: number } = {}): Promise<number[]> {
  gameEngine.setLayout(party.roomCode, playerId, IDENTITY);
  gameEngine.setReady(party.roomCode, playerId);
  gameEngine.publishStateChange(party);
  await tick(200);
  expect([...party.players.values()].every((p) => p.ready)).toBe(true);
  gameEngine.startGame(party.roomCode, playerId);
  gameEngine.publishStateChange(party);
  for (let guard = 0; guard < 400 && party.status === 'in_progress'; guard++) {
    if (opts.quitAfter !== undefined && party.calledNumbers.length >= opts.quitAfter) {
      gameEngine.quitGame(party.roomCode, playerId);
      break;
    }
    if (party.turnOrder[party.currentTurnIndex] === playerId) {
      const n = IDENTITY.find((x) => !party.calledNumbers.includes(x))!;
      gameEngine.callNumber(party.roomCode, playerId, n);
      gameEngine.publishStateChange(party);
    }
    await tick(60);
  }
  return [...party.calledNumbers];
}

function leave(party: PartyState, userId: string): void {
  if (partyStore.get(party.roomCode) === party && party.players.has(userId) && party.status !== 'in_progress') gameEngine.leaveParty(party.roomCode, userId);
}

describe('a daily room', () => {
  it('seats the day\'s three bots with their seeded boards, in the day\'s turn order', async () => {
    const party = startDaily(account());
    await tick(200);
    const plan = dailyPlan(DAY);
    expect(party.daily).toMatchObject({ day: DAY, number: 1, ranked: true, playerId: 'u1' });
    expect(party.players.size).toBe(4);
    for (const seat of party.daily!.bots) {
      expect(party.players.get(seat.userId)!.layout).toEqual(plan.bots.find((b) => b.seat === seat.seat)!.layout);
      expect(party.players.get(seat.userId)!.bot!.level).toBe(seat.level);
    }
    expect(party.daily!.bots.map((b) => b.level)).toEqual(plan.bots.map((b) => b.level));
    gameEngine.setLayout(party.roomCode, 'u1', IDENTITY);
    gameEngine.setReady(party.roomCode, 'u1');
    gameEngine.startGame(party.roomCode, 'u1');
    const seatOf = new Map<string, number>([['u1', 0], ...party.daily!.bots.map((b) => [b.userId, b.seat] as [string, number])]);
    expect(party.turnOrder.map((id) => seatOf.get(id))).toEqual(plan.order);
    expect(gameEngine.toPublicState(party, 'u1').daily).toEqual({ day: DAY, number: 1, ranked: true });
  });

  it('plays the same for everyone: the same calls bring the same bot calls', async () => {
    const first = startDaily(account('u1'));
    const a = await play(first, 'u1');
    leave(first, 'u1');
    const second = startDaily(account('u2', 'Ben'));
    const b = await play(second, 'u2');
    expect(b).toEqual(a);
    expect(second.winnerUserIds.map((id) => (id === 'u2' ? 'you' : 'bot')).sort()).toEqual(
      first.winnerUserIds.map((id) => (id === 'u1' ? 'you' : 'bot')).sort()
    );
  });

  it('records one ranked attempt, outside game history; the next one that day is practice', async () => {
    const party = startDaily(account());
    const calls = await play(party, 'u1');
    await dailyStore.flush();
    const entry = dailyStore.get(DAY, 'u1')!;
    expect(entry.outcome).toBe(party.winnerUserIds.includes('u1') ? 'won' : 'lost');
    expect(entry.calls).toBe(calls.length);
    expect(entry.finishedAt).toBe(party.finishedAt);
    expect(userStore.recordGame).not.toHaveBeenCalled();

    leave(party, 'u1');
    const again = startDaily(account());
    expect(again.daily!.ranked).toBe(false);
    await play(again, 'u1');
    expect(dailyStore.get(DAY, 'u1')).toEqual(entry);
    expect(dailyStatus({ userId: 'u1', guest: false })).toMatchObject({ canRank: false, you: { outcome: entry.outcome, calls: entry.calls } });
  });

  it('counts leaving mid-game as the attempt', async () => {
    const party = startDaily(account());
    await play(party, 'u1', { quitAfter: 4 });
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    await dailyStore.flush();
    expect(dailyStore.get(DAY, 'u1')).toMatchObject({ outcome: 'left', calls: null });
    expect(startDaily(account()).daily!.ranked).toBe(false);
  });

  it('uses the attempt up at the start, so a second tab opened before it is practice', async () => {
    const tab1 = startDaily(account());
    leave(tab1, 'u1');
    expect(partyStore.get(tab1.roomCode)).toBeUndefined(); // setup room closes when its only person leaves
    const tab2 = startDaily(account());
    expect(tab2.daily!.ranked).toBe(true);
    // Something else used the attempt meanwhile: decided again at the start.
    await dailyStore.put(DAY, 'u1', { name: 'Asha', outcome: 'lost', calls: 30, startedAt: 1, finishedAt: 2 });
    gameEngine.setLayout(tab2.roomCode, 'u1', IDENTITY);
    gameEngine.setReady(tab2.roomCode, 'u1');
    await tick(200);
    gameEngine.startGame(tab2.roomCode, 'u1');
    expect(tab2.daily!.ranked).toBe(false);
  });

  it('a room made before midnight IST and started after it is practice', async () => {
    vi.setSystemTime(Date.parse('2026-12-13T18:29:00Z'));
    const party = startDaily(account());
    expect(party.daily!.day).toBe(DAY);
    gameEngine.setLayout(party.roomCode, 'u1', IDENTITY);
    gameEngine.setReady(party.roomCode, 'u1');
    await tick(200);
    vi.setSystemTime(Date.parse('2026-12-13T18:31:00Z'));
    gameEngine.startGame(party.roomCode, 'u1');
    expect(party.daily!.ranked).toBe(false);
    expect(dailyStore.get(DAY, 'u1')).toBeUndefined();
    expect(dailyStore.get('2026-12-14', 'u1')).toBeUndefined();
  });

  it('guests play, unranked, as the room\'s only person', async () => {
    const guestId = newGuestId();
    const party = startDaily({ userId: guestId, displayName: 'Guesty', role: 'player', guest: true, deviceKey: null });
    expect(party.adminUserId).toBe(guestId);
    expect(party.daily!.ranked).toBe(false);
    await play(party, guestId);
    expect(party.status).toBe('finished');
    expect(dailyStore.entries(DAY)).toEqual([]);
    // A guest-hosted daily survives a restart snapshot.
    const parsed = parseRoomSnapshot({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: snapshotBody(party) }, party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.ok && parsed.party.daily).toEqual(party.daily);
  });

  it('keeps series play off: the series setting is refused like the others', () => {
    const party = startDaily(account());
    expect(party.series ?? null).toBeNull();
    for (const series of ['bo3', 'bo5', 'off']) {
      expect(() => gameEngine.updateSettings(party.roomCode, 'u1', { series })).toThrow(DAILY_LOCKED_ERROR);
    }
    expect(party.series ?? null).toBeNull();
    expect(gameEngine.toPublicState(party, 'u1').series).toBeNull();
  });

  it('never has hints, ranked or practice, and keeps them off through a restart snapshot', async () => {
    const ranked = startDaily(account());
    expect(ranked.daily!.ranked).toBe(true);
    for (const hints of ['three', 'unlimited', 'off']) {
      expect(() => gameEngine.updateSettings(ranked.roomCode, 'u1', { hints })).toThrow(DAILY_LOCKED_ERROR);
    }
    expect(ranked.hintsLocked).toBe(true);
    expect(gameEngine.toPublicState(ranked, 'u1').settings.hints).toBe('off');
    gameEngine.setLayout(ranked.roomCode, 'u1', IDENTITY);
    gameEngine.setReady(ranked.roomCode, 'u1');
    await tick(200);
    gameEngine.startGame(ranked.roomCode, 'u1');
    gameEngine.publishStateChange(ranked);
    // Even a stored setting that says otherwise reads off in a daily room.
    ranked.settings = { ...ranked.settings, hints: 'unlimited' };
    for (let guard = 0; guard < 100 && ranked.turnOrder[ranked.currentTurnIndex] !== 'u1'; guard++) await tick(60);
    expect(ranked.turnOrder[ranked.currentTurnIndex]).toBe('u1');
    await expect(requestHint(ranked.roomCode, 'u1')).rejects.toThrow(HINT_OFF_ERROR);
    expect(ranked.players.get('u1')!.hintsUsed ?? 0).toBe(0);

    // Restored from a snapshot, with the flag and (an older snapshot) without it.
    const body = snapshotBody(ranked);
    expect(body.hintsLocked).toBe(true);
    for (const room of [body, { ...body, hintsLocked: undefined }]) {
      const parsed = parseRoomSnapshot({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room }, ranked.roomCode);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(gameEngine.toPublicState(parsed.party, 'u1').settings.hints).toBe('off');
    }
    await play2End(ranked);

    // A second go the same day is practice: still no hints.
    leave(ranked, 'u1');
    const practice = startDaily(account());
    expect(practice.daily!.ranked).toBe(false);
    expect(practice.hintsLocked).toBe(true);
    expect(gameEngine.toPublicState(practice, 'u1').settings.hints).toBe('off');
    expect(() => gameEngine.updateSettings(practice.roomCode, 'u1', { hints: 'three' })).toThrow(DAILY_LOCKED_ERROR);
  });

  it('has no host controls: bots, kicks, settings, Play again and End game are refused', async () => {
    const party = startDaily(account());
    const botId = party.daily!.bots[0].userId;
    expect(() => gameEngine.addBot(party.roomCode, 'u1', 'easy')).toThrow(DAILY_LOCKED_ERROR);
    expect(() => gameEngine.kickPlayer(party.roomCode, 'u1', botId)).toThrow(DAILY_LOCKED_ERROR);
    expect(() => gameEngine.updateSettings(party.roomCode, 'u1', { turnSeconds: 90 })).toThrow(DAILY_LOCKED_ERROR);
    gameEngine.setLayout(party.roomCode, 'u1', IDENTITY);
    gameEngine.setReady(party.roomCode, 'u1');
    await tick(200);
    gameEngine.startGame(party.roomCode, 'u1');
    gameEngine.publishStateChange(party);
    expect(() => gameEngine.endGame(party.roomCode, 'u1')).toThrow(DAILY_LOCKED_ERROR);
    await play2End(party);
    expect(() => gameEngine.restartGame(party.roomCode, 'u1')).toThrow(DAILY_LOCKED_ERROR);
  });

  it('refuses to start while the player is live in another room', () => {
    const other = gameEngine.createParty('u1', 'Asha', 'player');
    gameEngine.joinParty(other.roomCode, 'u2', 'Ben', 'player');
    gameEngine.setLayout(other.roomCode, 'u1', IDENTITY);
    expect(() => startDaily(account())).toThrow(/already in room/);
  });
});

/** Plays a started daily to the end with the player calling lowest-first. */
async function play2End(party: PartyState): Promise<void> {
  const playerId = party.daily!.playerId;
  for (let guard = 0; guard < 400 && party.status === 'in_progress'; guard++) {
    if (party.turnOrder[party.currentTurnIndex] === playerId) {
      gameEngine.callNumber(party.roomCode, playerId, IDENTITY.find((x) => !party.calledNumbers.includes(x))!);
      gameEngine.publishStateChange(party);
    }
    await tick(60);
  }
  expect(party.status).toBe('finished');
}

describe('the board and streaks', () => {
  const put = (id: string, name: string, outcome: 'won' | 'lost' | 'left' | 'playing', calls: number | null, finishedAt: number | null) =>
    dailyStore.put(DAY, id, { name, outcome, calls, startedAt: 1, finishedAt });

  it('ranks winners by fewest calls, then earliest finish; everyone else after', () => {
    void put('a', 'Ann', 'won', 19, 500);
    void put('b', 'Bo', 'won', 17, 900);
    void put('c', 'Cy', 'won', 17, 800);
    void put('d', 'Di', 'lost', 18, 100);
    void put('e', 'Ed', 'left', null, 50);
    void put('f', 'Fi', 'playing', null, null);
    const board = dailyBoard(DAY, 'b');
    expect(board.rows.map((r) => [r.displayName, r.rank])).toEqual([
      ['Cy', 1],
      ['Bo', 2],
      ['Ann', 3],
      ['Di', null],
      ['Ed', null],
      ['Fi', null],
    ]);
    expect(board.me).toMatchObject({ displayName: 'Bo', rank: 2, you: true });
    expect(board).toMatchObject({ players: 6, winners: 3, number: 1 });
    expect(dailyStatus({ userId: 'b', guest: false }).you).toEqual({ outcome: 'won', calls: 17, rank: 2 });
  });

  it('friends are the viewer and the accounts they shared a real game with', () => {
    const users = [
      { id: 'me', displayName: 'Me', games: [{ roomCode: 'X', playedAt: '', opponents: ['ann', 'Bot 1'], won: true }] },
      { id: 'a', displayName: 'Ann', games: [] },
      { id: 'z', displayName: 'Zed', games: [] },
    ] as unknown as User[];
    vi.mocked(userStore.byId).mockImplementation((id) => users.find((u) => u.id === id));
    vi.mocked(userStore.all).mockReturnValue(users);
    expect([...friendIds('me')].sort()).toEqual(['a', 'me']);
    void put('me', 'Me', 'won', 20, 1);
    void put('a', 'Ann', 'won', 18, 1);
    void put('z', 'Zed', 'won', 16, 1);
    expect(dailyBoard(DAY, 'me', 'friends').rows.map((r) => r.displayName)).toEqual(['Ann', 'Me']);
    expect(dailyBoard(DAY, 'me', 'all').rows.map((r) => r.displayName)).toEqual(['Zed', 'Ann', 'Me']);
  });

  it('streaks count days in a row with a ranked attempt', async () => {
    for (const day of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']) {
      await dailyStore.put(day, 'u1', { name: 'Asha', outcome: 'lost', calls: 20, startedAt: 1, finishedAt: 2 });
    }
    expect(dailyStreak('u1')).toEqual({ current: 4, best: 4, lastDay: DAY });
    expect(dailyStatus({ userId: 'u1', guest: false }).streak).toMatchObject({ current: 4 });
    expect(dailyStatus(null)).toMatchObject({ streak: null, you: null, canRank: false, number: 1 });
    expect(dailyStatus(null).nextAt).toBe(Date.parse('2026-12-13T18:30:00Z'));
  });
});

describe('a daily room on a server with a daily secret', () => {
  afterEach(() => {
    delete process.env.BINGO_DAILY_SECRET;
  });

  // The bots run in the shared engine, which can't read the environment: the
  // server plugs its secret in (game/engine.ports.ts).
  it("gives the bots the boards of the secret's plan", async () => {
    process.env.BINGO_DAILY_SECRET = 'test-daily-secret';
    const party = startDaily(account());
    await tick(200);
    const plan = dailyPlan(DAY, 'test-daily-secret');
    expect(plan.bots.map((b) => b.layout)).not.toEqual(dailyPlan(DAY).bots.map((b) => b.layout));
    for (const seat of party.daily!.bots) {
      expect(party.players.get(seat.userId)!.layout).toEqual(plan.bots.find((b) => b.seat === seat.seat)!.layout);
    }
  });
});
