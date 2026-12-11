import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { BotAgent } from './bot.agent';
import { InProcessHub } from './bot.inprocess';
import { BotPool } from './bot.pool';
import { seededRng, uncalledNumbers } from './bot.strategy';

const lowFirst = (view: { calledNumbers: readonly number[] }) => uncalledNumbers(view.calledNumbers)[0];

let hub: InProcessHub;

beforeEach(() => {
  vi.useFakeTimers();
  hub = new InProcessHub();
  hub.attachToEngine();
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  gameEngine.stopAllTimers();
  vi.useRealTimers();
});

/** Advances fake time in small steps until the predicate holds (or a generous budget runs out). */
async function runUntil(done: () => boolean, budgetMs = 120_000) {
  for (let t = 0; t < budgetMs && !done(); t += 100) await vi.advanceTimersByTimeAsync(100);
}

describe('BotAgent on the real engine', () => {
  it('a scripted human hosts, a pooled bot joins, and they play a full game to a finish', async () => {
    const party = gameEngine.createParty('human', 'Human', 'admin');
    const room = party.roomCode;
    const human = new BotAgent({
      seat: hub.seat(room, 'human'),
      level: 'easy',
      rng: seededRng(1),
      displayName: 'Human',
      thinkMs: [200, 200],
      chooser: lowFirst,
      startWhenPlayers: 2,
    });
    await human.start();

    const pool = new BotPool({ seed: 7, thinkMs: [300, 600] });
    const bot = pool.acquire(room, { seat: hub.seat(room, 'bot-1'), level: 'hard' });
    await runUntil(() => party.status === 'finished');

    expect(party.status).toBe('finished');
    expect(party.winnerUserIds.length).toBeGreaterThan(0);
    expect(party.calls.every((c) => !c.auto)).toBe(true); // nobody timed out: both seats played every turn
    expect(bot.calls).toBeGreaterThan(0);
    expect(bot.calls + human.calls).toBe(party.calledNumbers.length);
    // The game is over: the bot stopped and the pool released it by itself.
    expect(bot.state).toBe('stopped');
    expect(human.state).toBe('stopped');
    expect(pool.metrics()).toMatchObject({ active: 0, size: 1, released: 1 });
    expect(hub.listenerCount()).toBe(0);
  });

  it('closing the party mid-game stops the bot with no timer left behind', async () => {
    const party = gameEngine.createParty('human', 'Human', 'admin');
    const room = party.roomCode;
    const human = new BotAgent({
      seat: hub.seat(room, 'human'),
      level: 'easy',
      rng: seededRng(2),
      displayName: 'Human',
      thinkMs: [200, 200],
      chooser: lowFirst,
      startWhenPlayers: 2,
    });
    await human.start();
    const pool = new BotPool({ seed: 3, thinkMs: [5_000, 5_000] });
    const bot = pool.acquire(room, { seat: hub.seat(room, 'bot-1'), level: 'normal' });
    await runUntil(() => bot.thinking);
    expect(party.status).toBe('in_progress');
    gameEngine.closeParty(party);
    expect(bot.state).toBe('stopped');
    expect(pool.metrics()).toMatchObject({ active: 0, size: 1 });
    expect(hub.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('two bots can play each other with a scripted host, at every level', async () => {
    const party = gameEngine.createParty('human', 'Human', 'admin');
    const room = party.roomCode;
    const human = new BotAgent({
      seat: hub.seat(room, 'human'),
      level: 'easy',
      rng: seededRng(4),
      displayName: 'Human',
      thinkMs: [100, 100],
      chooser: (v, _id, rng) => { const left = uncalledNumbers(v.calledNumbers); return left[Math.floor(rng() * left.length)]; },
      startWhenPlayers: 3,
    });
    await human.start();
    const pool = new BotPool({ seed: 5, thinkMs: [100, 300] });
    pool.acquire(room, { seat: hub.seat(room, 'bot-easy'), level: 'easy' });
    pool.acquire(room, { seat: hub.seat(room, 'bot-hard'), level: 'hard' });
    await runUntil(() => party.status === 'finished');
    expect(party.status).toBe('finished');
    expect(new Set(party.calledNumbers).size).toBe(party.calledNumbers.length);
    expect(pool.metrics()).toMatchObject({ active: 0, released: 2 });
  });
});

describe('BotAgent pace: the room bot speed', () => {
  for (const [speed, thinkMs] of [
    ['relaxed', 2_000],
    ['normal', 1_000],
    ['fast', 400],
  ] as const) {
    it(`thinks ${thinkMs} ms on a 1 s base when the room's bot speed is ${speed}`, async () => {
      const party = gameEngine.createParty('human', 'Human', 'admin');
      const room = party.roomCode;
      gameEngine.updateSettings(room, 'human', { botSpeed: speed });
      const bot = new BotAgent({ seat: hub.seat(room, 'bot-1'), level: 'easy', rng: seededRng(4), displayName: 'Bot 1', thinkMs: [1_000, 1_000] });
      await bot.start();
      await runUntil(() => party.players.get('bot-1')?.ready === true);
      gameEngine.setLayout(room, 'human', Array.from({ length: 25 }, (_, i) => i + 1));
      gameEngine.setReady(room, 'human');
      gameEngine.startGame(room, 'human');
      // The bot is up first.
      party.turnOrder = ['bot-1', 'human'];
      party.currentTurnIndex = 0;
      gameEngine.scheduleTurnTimer(party);
      gameEngine.publishStateChange(party);

      await vi.advanceTimersByTimeAsync(thinkMs - 1);
      expect(party.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(party.calls).toEqual([expect.objectContaining({ byUserId: 'bot-1', auto: false })]);
      bot.stop();
    });
  }
});
