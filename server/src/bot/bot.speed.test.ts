import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { BotAgent, PRODUCT_THINK_MS } from './bot.agent';
import { InProcessHub } from './bot.inprocess';
import { BotPool } from './bot.pool';
import { seededRng, uncalledNumbers } from './bot.strategy';
import { LETHAL_BUDGET_MS } from './bot.lethal';
import { BOT_SPEED_FACTOR } from '../party/room.settings';
import { SPEED_TURN_SECONDS } from '../types';

/** Speed mode: bots play fast whatever the host picked, and every bot call lands inside the 10 s turn. */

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

async function runUntil(done: () => boolean, budgetMs = 300_000) {
  for (let t = 0; t < budgetMs && !done(); t += 50) await vi.advanceTimersByTimeAsync(50);
}

/** The longest wait between two calls (each turn starts when the last call lands). */
function longestGapMs(calls: readonly { at: number }[], start: number): number {
  let prev = start;
  let longest = 0;
  for (const c of calls) {
    longest = Math.max(longest, c.at - prev);
    prev = c.at;
  }
  return longest;
}

async function playGame(boardSize: 5 | 6, speed: boolean, level: 'normal' | 'lethal') {
  const party = gameEngine.createParty('human', 'Human', 'admin');
  const room = party.roomCode;
  gameEngine.updateSettings(room, 'human', { botSpeed: 'relaxed' });
  if (speed) gameEngine.updateSettings(room, 'human', { speed: true });
  if (boardSize === 6) gameEngine.updateSettings(room, 'human', { boardSize: 6 });
  const pool = new BotPool({ seed: 5 });
  const bot = pool.acquire(room, { seat: hub.seat(room, 'bot-1'), level });
  const pool2 = new BotPool({ seed: 9 });
  pool2.acquire(room, { seat: hub.seat(room, 'bot-2'), level });
  const human = new BotAgent({
    seat: hub.seat(room, 'human'),
    level: 'easy',
    rng: seededRng(4),
    displayName: 'Human',
    thinkMs: PRODUCT_THINK_MS,
    chooser: (view) => uncalledNumbers(view.calledNumbers, boardSize)[0],
    startWhenPlayers: 3,
  });
  await human.start();
  await runUntil(() => party.status !== 'setup');
  const startedAt = Date.now();
  await runUntil(() => party.status === 'finished');
  return { party, bot, startedAt };
}

describe('Speed mode: bots keep up', () => {
  it('the fast pace tops out at 1 s and the worst Lethal think still fits the 10 s turn', () => {
    const slowest = PRODUCT_THINK_MS[1] * BOT_SPEED_FACTOR.fast;
    expect(slowest).toBeLessThanOrEqual(1_000);
    expect(slowest + LETHAL_BUDGET_MS + 1_000).toBeLessThan(SPEED_TURN_SECONDS * 1_000);
  });

  for (const [size, level] of [[5, 'normal'], [6, 'lethal']] as const) {
    it(`${size}x${size} ${level} bots call every turn within a second, never by the turn timer, even if the host had picked Relaxed`, async () => {
      const { party, startedAt } = await playGame(size, true, level);
      expect(party.status).toBe('finished');
      expect(party.settings).toMatchObject({ botSpeed: 'relaxed', speed: true });
      expect(party.calls.length).toBeGreaterThan(0);
      expect(party.calls.every((c) => !c.auto)).toBe(true);
      expect(longestGapMs(party.calls, startedAt)).toBeLessThanOrEqual(1_100);
    });
  }

  it('the same room without Speed and Relaxed bots is slower (the lock is what makes it fast)', async () => {
    const { party, startedAt } = await playGame(5, false, 'normal');
    expect(longestGapMs(party.calls, startedAt)).toBeGreaterThan(1_100);
  });
});
