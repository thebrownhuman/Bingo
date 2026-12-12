import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine, GameError } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from '../party/room.snapshot';
import { userStore } from '../db/userStore';
import { newGuestId } from '../guest/guest.identity';
import { PartyState } from '../types';
import {
  BOT_HOST_ONLY_ERROR,
  BOT_LEVEL_ERROR,
  BOT_ROOM_FULL_ERROR,
  BOT_SETUP_ONLY_ERROR,
  BOT_UNAVAILABLE_ERROR,
  isBotId,
} from './bot.identity';
import { BotService } from './bot.service';
import { uncalledNumbers } from './bot.strategy';
import { countCompletedLines } from '../game/board.util';

/**
 * Practice bots wired into the product: bot seats added through the engine,
 * played by the bot service's pool, on the real engine with fake timers.
 */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const THINK: [number, number] = [50, 50];

let bots: BotService | null = null;
let observersBefore = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(userStore.recordGame).mockReset();
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(() => {});
  gameEngine.onPlayerRemoved(() => {});
  observersBefore = gameEngine.observerCount();
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  bots?.shutdown();
  bots = null;
  configureTiming(DEFAULT_TIMING);
  gameEngine.stopAllTimers();
  vi.clearAllTimers();
  vi.useRealTimers();
});

function startBots(maxActive = 50): BotService {
  bots = new BotService({ maxActive, thinkMs: THINK, seed: 7, log: () => {} });
  return bots;
}

function hostParty(hostId = 'host', maxPlayers = 8): PartyState {
  return gameEngine.createParty(hostId, hostId.toUpperCase(), 'admin', maxPlayers);
}

/** Lets microtasks and bot think timers run. */
async function tick(ms = 100): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

function botsIn(party: PartyState) {
  return [...party.players.values()].filter((p) => p.bot);
}

async function readyHumanAndStart(party: PartyState, humanId = 'host', layout = IDENTITY): Promise<void> {
  gameEngine.setLayout(party.roomCode, humanId, layout);
  gameEngine.setReady(party.roomCode, humanId);
  gameEngine.publishStateChange(party);
  await tick();
  expect(botsIn(party).every((b) => b.ready)).toBe(true);
  gameEngine.startGame(party.roomCode, humanId);
  gameEngine.publishStateChange(party);
}

/** The human calls the lowest number left whenever it is their turn, until the game ends. */
async function playOut(party: PartyState, humanIds: string[] = ['host'], budgetMs = 120_000): Promise<void> {
  for (let t = 0; t < budgetMs && party.status === 'in_progress'; t += 100) {
    const turn = party.turnOrder[party.currentTurnIndex];
    if (humanIds.includes(turn)) {
      gameEngine.callNumber(party.roomCode, turn, uncalledNumbers(party.calledNumbers)[0]);
      gameEngine.publishStateChange(party);
    }
    await tick();
  }
}

describe('addBot', () => {
  it('seats a bot (bot-<uuid>, level, never a guest) that arranges its board and readies itself', async () => {
    startBots();
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'easy');
    expect(isBotId(botUserId)).toBe(true);
    const seat = party.players.get(botUserId)!;
    expect(seat).toMatchObject({ bot: { level: 'easy' }, guest: false, role: 'player', connected: true, displayName: 'Bot 1' });
    await tick();
    expect(seat.ready).toBe(true);
    expect(seat.layout.filter((n) => n !== null)).toHaveLength(25);
    const view = gameEngine.toPublicState(party, 'host');
    expect(view.players.find((p) => p.userId === botUserId)).toMatchObject({ bot: { level: 'easy' }, guest: false });
    expect(view.practice).toBe(true);
    // Names don't clash.
    const second = gameEngine.addBot(party.roomCode, 'host', 'hard');
    expect(party.players.get(second.botUserId)!.displayName).toBe('Bot 2');
  });

  it('only the host may add bots, only in setup, within the seat cap and with a known level', async () => {
    startBots();
    const party = hostParty('host', 3);
    gameEngine.joinParty(party.roomCode, 'p2', 'P2', 'player');
    const guest = newGuestId();
    expect(() => gameEngine.addBot(party.roomCode, 'p2', 'easy')).toThrow(BOT_HOST_ONLY_ERROR);
    expect(() => gameEngine.addBot(party.roomCode, 'host', 'brutal' as never)).toThrow(BOT_LEVEL_ERROR);
    gameEngine.joinParty(party.roomCode, guest, 'Visitor', 'player', { guest: true });
    expect(() => gameEngine.addBot(party.roomCode, guest, 'easy')).toThrow(BOT_HOST_ONLY_ERROR);
    // Room of 3 is full now.
    expect(() => gameEngine.addBot(party.roomCode, 'host', 'easy')).toThrow(BOT_ROOM_FULL_ERROR);
    gameEngine.kickPlayer(party.roomCode, 'host', guest);
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    expect(party.players.size).toBe(3);

    const other = hostParty('host2');
    gameEngine.addBot(other.roomCode, 'host2', 'easy');
    await tick();
    gameEngine.setLayout(other.roomCode, 'host2', IDENTITY);
    gameEngine.setReady(other.roomCode, 'host2');
    gameEngine.startGame(other.roomCode, 'host2');
    expect(() => gameEngine.addBot(other.roomCode, 'host2', 'easy')).toThrow(BOT_SETUP_ONLY_ERROR);
  });

  it('is refused with the pool message when every bot is busy, and leaves no seat behind', () => {
    const service = startBots(1);
    const a = hostParty('a');
    const b = hostParty('b');
    gameEngine.addBot(a.roomCode, 'a', 'easy');
    expect(() => gameEngine.addBot(b.roomCode, 'b', 'easy')).toThrow('All practice bots are busy right now (1 games). Try again in a minute.');
    expect(b.players.size).toBe(1);
    expect(service.metrics()).toMatchObject({ active: 1, refused: 1 });
  });

  it('is refused when no bot service runs', () => {
    const party = hostParty();
    expect(() => gameEngine.addBot(party.roomCode, 'host', 'easy')).toThrow(BOT_UNAVAILABLE_ERROR);
    expect(party.players.size).toBe(1);
  });

  it('a bot id always means a bot seat, even when joined without the option', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'bot-x', 'X', 'player');
    expect(party.players.get('bot-x')!.bot).toEqual({ level: 'normal' });
  });
});

describe('bots are never host', () => {
  it('the host leaving a setup room of bots and guests closes it and frees the bots', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.joinParty(party.roomCode, newGuestId(), 'Visitor', 'player', { guest: true });
    await tick();
    expect(service.metrics().active).toBe(1);
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('the host leaving hands the role to the next account, skipping bots', () => {
    startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.joinParty(party.roomCode, 'p2', 'P2', 'player');
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(party.adminUserId).toBe('p2');
  });

  it('the host quitting mid-game with only bots left ends the game, closes the room and records nothing', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    await readyHumanAndStart(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    await tick();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('an away host never hands the role to a bot; with no person connected the bots wait and the room closes after the abandon time', async () => {
    configureTiming({ disconnectGraceMs: 1_000, abandonedGameMs: 10_000 });
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    await readyHumanAndStart(party);
    // Bot's turn or the host's: either way, once the host is away nothing more is called.
    gameEngine.handleDisconnect(party.roomCode, 'host', (p) => gameEngine.publishStateChange(p));
    await tick(1_100);
    expect(party.players.get('host')!.away).toBe(true);
    expect(party.adminUserId).toBe('host');
    const calls = party.calledNumbers.length;
    await tick(5_000);
    expect(party.calledNumbers.length).toBe(calls);
    expect(gameEngine.toPublicState(party, 'host').turnEndsAt).toBeNull();
    await tick(6_000);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('bots are exempt from disconnect handling', () => {
    startBots();
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.handleDisconnect(party.roomCode, botUserId, () => {});
    expect(party.players.get(botUserId)!.connected).toBe(true);
  });
});

describe('a practice game', () => {
  it('plays to a finish against two bots and records no history for anyone', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.addBot(party.roomCode, 'host', 'hard');
    await readyHumanAndStart(party);
    await playOut(party);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds.length).toBeGreaterThan(0);
    // Each bot called on its own turns (not the turn timer).
    const botCalls = party.calls.filter((c) => isBotId(c.byUserId));
    expect(botCalls.length).toBeGreaterThan(0);
    expect(botCalls.every((c) => !c.auto)).toBe(true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
    // Bots stay seated on the results screen, but their agents are freed.
    await tick();
    expect(botsIn(party)).toHaveLength(2);
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
    // Play again: the same bots stay seated at the same levels and ready themselves again.
    const levelsBefore = botsIn(party).map((b) => [b.userId, b.bot!.level]);
    gameEngine.restartGame(party.roomCode, 'host');
    expect(botsIn(party).map((b) => [b.userId, b.bot!.level])).toEqual(levelsBefore);
    expect(service.metrics()).toMatchObject({ active: 2, games: 1 });
    gameEngine.publishStateChange(party);
    await tick();
    expect(botsIn(party).every((b) => b.ready && !b.layout.includes(null))).toBe(true);
    expect(gameEngine.toPublicState(party, 'host').practice).toBe(true);
    // And they play the rematch through.
    await readyHumanAndStart(party);
    await playOut(party);
    expect(party.status).toBe('finished');
    await tick();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('plays to a finish against a lethal bot', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'lethal');
    expect(botsIn(party).map((b) => b.bot!.level)).toEqual(['lethal']);
    await readyHumanAndStart(party);
    await playOut(party);
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds.length).toBeGreaterThan(0);
    const botCalls = party.calls.filter((c) => isBotId(c.byUserId));
    expect(botCalls.length).toBeGreaterThan(0);
    expect(botCalls.every((c) => !c.auto)).toBe(true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
    await tick();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it("re-arranges a lethal bot's board when bots join or leave during setup", async () => {
    startBots();
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'lethal');
    const lethal = party.players.get(botUserId)!;
    const EARLY = Array.from({ length: 16 }, (_, i) => i + 1);
    // 'exploit' finishes on 1-16 alone; 'edge' also needs two later numbers.
    const style = () => (countCompletedLines(lethal.layout, EARLY) >= 5 ? 'exploit' : 'edge');
    const change = async (fn: () => void) => {
      fn();
      gameEngine.publishStateChange(party);
      await tick();
    };

    await tick();
    expect(lethal.ready).toBe(true);
    expect(style()).toBe('exploit');

    // Nothing about the bots changed: the board stays as it is.
    const before = [...lethal.layout];
    await change(() => gameEngine.setLayout(party.roomCode, 'host', IDENTITY));
    expect(lethal.layout).toEqual(before);

    const hard1 = gameEngine.addBot(party.roomCode, 'host', 'hard').botUserId;
    await tick();
    expect(style()).toBe('edge');
    expect(lethal.ready).toBe(true);

    const hard2 = gameEngine.addBot(party.roomCode, 'host', 'hard').botUserId;
    await tick();
    expect(style()).toBe('exploit');
    expect(lethal.ready).toBe(true);

    await change(() => gameEngine.kickPlayer(party.roomCode, 'host', hard2));
    expect(style()).toBe('edge');
    expect(lethal.ready).toBe(true);

    await change(() => gameEngine.kickPlayer(party.roomCode, 'host', hard1));
    expect(style()).toBe('exploit');
    expect(lethal.ready).toBe(true);

    // And it still plays the game on that board.
    const final = [...lethal.layout];
    await readyHumanAndStart(party);
    await playOut(party);
    expect(party.status).toBe('finished');
    expect(lethal.layout).toEqual(final);
  });

  it('a person quitting a practice game gets no loss recorded', async () => {
    startBots();
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'p2', 'P2', 'player');
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.setLayout(party.roomCode, 'p2', IDENTITY);
    gameEngine.setReady(party.roomCode, 'p2');
    await readyHumanAndStart(party);
    gameEngine.quitGame(party.roomCode, 'p2');
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('End game keeps the bots, which ready up again for the next round', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    await readyHumanAndStart(party);
    gameEngine.endGame(party.roomCode, 'host');
    gameEngine.publishStateChange(party);
    expect(botsIn(party)).toHaveLength(1);
    await tick();
    expect(service.metrics().active).toBe(1);
    expect(botsIn(party)[0].ready).toBe(true);
    // Closing the room still frees them.
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('Play again with the pool full drops only the bots it cannot restart', async () => {
    const service = startBots(2);
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.addBot(party.roomCode, 'host', 'hard');
    await readyHumanAndStart(party);
    await playOut(party);
    await tick();
    expect(service.metrics().active).toBe(0);
    // Another room takes one of the two pool slots meanwhile.
    const other = hostParty('other');
    gameEngine.addBot(other.roomCode, 'other', 'normal');
    const removed: string[] = [];
    gameEngine.onPlayerRemoved((_room, userId) => removed.push(userId));
    gameEngine.restartGame(party.roomCode, 'host');
    expect(botsIn(party)).toHaveLength(1);
    expect(removed).toHaveLength(1);
    expect(service.metrics().active).toBe(2);
  });
});

describe('kicking a bot', () => {
  it('in setup removes the seat and releases its pool bot', async () => {
    const service = startBots();
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'easy');
    await tick();
    expect(service.metrics().active).toBe(1);
    gameEngine.kickPlayer(party.roomCode, 'host', botUserId);
    expect(party.players.has(botUserId)).toBe(false);
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
  });

  it('mid-game takes the bot out of the turn order and releases its pool bot', async () => {
    const service = startBots();
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'p2', 'P2', 'player');
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'easy');
    gameEngine.setLayout(party.roomCode, 'p2', [...IDENTITY].reverse());
    gameEngine.setReady(party.roomCode, 'p2');
    await readyHumanAndStart(party);
    gameEngine.kickPlayer(party.roomCode, 'host', botUserId);
    expect(party.players.get(botUserId)!.quit).toBe(true);
    expect(party.turnOrder).not.toContain(botUserId);
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
    expect(service.pool.agents()).toHaveLength(0);
  });
});

describe('restart: snapshot and restore', () => {
  it('a bot seat survives a snapshot round trip and a pool bot picks it up mid-game', async () => {
    startBots();
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'normal');
    await readyHumanAndStart(party);
    // Play a little.
    for (let i = 0; i < 4 && party.status === 'in_progress'; i++) {
      if (party.turnOrder[party.currentTurnIndex] === 'host') {
        gameEngine.callNumber(party.roomCode, 'host', uncalledNumbers(party.calledNumbers)[0]);
        gameEngine.publishStateChange(party);
      }
      await tick(200);
    }
    expect(party.status).toBe('in_progress');
    const file = { version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room: snapshotBody(party) };
    expect(file.room.players.find((p) => p.userId === botUserId)!.bot).toEqual({ level: 'normal' });

    // "Restart": everything in memory goes, then a new server boots.
    bots!.shutdown();
    gameEngine.stopAllTimers();
    partyStore.clear();
    const service = startBots();
    const parsed = parseRoomSnapshot(JSON.parse(JSON.stringify(file)), party.roomCode);
    if (!parsed.ok) throw new Error(parsed.error);
    const restored = parsed.party;
    gameEngine.restoreParty(restored);
    expect(restored.players.get(botUserId)).toMatchObject({ bot: { level: 'normal' }, connected: true });
    expect(service.metrics().active).toBe(1);
    // Paused until a person is back: the bot doesn't call.
    const calls = restored.calledNumbers.length;
    await tick(3_000);
    expect(restored.calledNumbers.length).toBe(calls);

    // The host reconnects; the bot carries on and the game finishes.
    gameEngine.heartbeat(restored.roomCode, 'host');
    gameEngine.publishStateChange(restored);
    await playOut(restored);
    expect(restored.status).toBe('finished');
    const botCallsAfter = restored.calls.slice(calls).filter((c) => c.byUserId === botUserId);
    expect(botCallsAfter.length).toBeGreaterThan(0);
    expect(botCallsAfter.every((c) => !c.auto)).toBe(true);
    expect(userStore.recordGame).not.toHaveBeenCalled();
  });

  it('snapshot validation: a bot flag must match a bot id, a bot is never host or a guest', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'bot-1', 'Bot 1', 'player', { bot: 'easy' });
    const body = snapshotBody(party);
    const parse = (room: unknown) => parseRoomSnapshot({ version: ROOM_SNAPSHOT_VERSION, savedAt: Date.now(), room });
    expect(parse(body).ok).toBe(true);
    const withPlayer = (i: number, patch: object) => ({ ...body, players: body.players.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
    expect(parse(withPlayer(1, { bot: null }))).toMatchObject({ ok: false, error: 'players[1].bot does not match its userId' });
    expect(parse(withPlayer(0, { bot: { level: 'easy' } }))).toMatchObject({ ok: false, error: 'players[0].bot does not match its userId' });
    expect(parse(withPlayer(1, { bot: { level: 'godlike' } }))).toMatchObject({ ok: false, error: 'players[1].bot has an unknown level' });
    expect(parse(withPlayer(1, { role: 'admin' }))).toMatchObject({ ok: false });
    expect(parse({ ...body, adminUserId: 'bot-1' })).toMatchObject({ ok: false, error: 'the host is a bot' });
    // Files written before bots load as people.
    const old = { ...body, players: [body.players[0]].map(({ bot: _bot, ...rest }) => rest) };
    const parsed = parse(old);
    expect(parsed.ok && parsed.party.players.get('host')!.bot).toBe(null);
  });
});

describe('no leaks', () => {
  it('after games end and rooms close, no agent, hub listener, observer or timer is left', async () => {
    const service = startBots();
    const finished = hostParty('a');
    gameEngine.addBot(finished.roomCode, 'a', 'hard');
    await readyHumanAndStart(finished, 'a');
    await playOut(finished, ['a']);
    expect(finished.status).toBe('finished');

    const closedMidGame = hostParty('b');
    gameEngine.addBot(closedMidGame.roomCode, 'b', 'easy');
    gameEngine.addBot(closedMidGame.roomCode, 'b', 'normal');
    await readyHumanAndStart(closedMidGame, 'b');
    await tick(300);
    gameEngine.closeParty(closedMidGame);

    const closedInSetup = hostParty('c');
    gameEngine.addBot(closedInSetup.roomCode, 'c', 'easy');
    gameEngine.leaveParty(closedInSetup.roomCode, 'c');

    await tick();
    expect(service.metrics()).toMatchObject({ active: 0, games: 0 });
    expect(service.pool.agents()).toHaveLength(0);
    expect(service.hub.listenerCount()).toBe(0);

    gameEngine.closeParty(finished);
    service.shutdown();
    bots = null;
    gameEngine.stopAllTimers();
    expect(gameEngine.observerCount()).toBe(observersBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bot errors are GameErrors for the socket layer', () => {
    startBots();
    const party = hostParty();
    try {
      gameEngine.addBot(party.roomCode, 'nobody', 'easy');
    } catch (err) {
      expect(err).toBeInstanceOf(GameError);
    }
  });
});
