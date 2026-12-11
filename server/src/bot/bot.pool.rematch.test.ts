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

async function runUntil(done: () => boolean, budgetMs = 120_000) {
  for (let t = 0; t < budgetMs && !done(); t += 100) await vi.advanceTimersByTimeAsync(100);
}

describe('BotPool auto-release on the real engine', () => {
  it('a finished bot leaves the room, so the host can restart and start a rematch without kicking it', async () => {
    const party = gameEngine.createParty('human', 'Human', 'admin');
    const room = party.roomCode;
    const human = new BotAgent({
      seat: hub.seat(room, 'human'),
      level: 'easy',
      rng: seededRng(21),
      displayName: 'Human',
      thinkMs: [100, 100],
      chooser: (v) => uncalledNumbers(v.calledNumbers)[0],
      startWhenPlayers: 2,
      stayForRematch: true,
    });
    await human.start();
    const pool = new BotPool({ seed: 9, thinkMs: [100, 200] });
    pool.acquire(room, { seat: hub.seat(room, 'bot-1'), level: 'normal' });

    await runUntil(() => party.status === 'finished');
    expect(party.status).toBe('finished');
    await runUntil(() => pool.metrics().active === 0);

    // The bot gave its seat back and the pool released it.
    expect(party.players.has('bot-1')).toBe(false);
    expect(pool.metrics()).toMatchObject({ active: 0, released: 1 });

    // Host restarts: nobody unready is left behind to block Start.
    gameEngine.restartGame(room, 'human');
    expect(party.status).toBe('setup');
    expect([...party.players.keys()]).toEqual(['human']);

    // A fresh bot joins for the rematch and the game runs to a finish with no kick.
    pool.acquire(room, { seat: hub.seat(room, 'bot-2'), level: 'normal' });
    await runUntil(() => party.status === 'in_progress');
    expect(party.status).toBe('in_progress');
    await runUntil(() => party.status === 'finished');
    expect(party.status).toBe('finished');
    await runUntil(() => pool.metrics().active === 0);
    expect(party.players.has('bot-2')).toBe(false);
    expect(pool.metrics()).toMatchObject({ active: 0, released: 2 });

    human.stop();
    expect(hub.listenerCount()).toBe(0);
  });
});
