import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The information boundary: a bot plays like a real player and never sees an
 * opponent's board. Every input the strategy gets, across whole games on the
 * real engine and in the pure simulator, is deep-searched for any 25-entry
 * array (a board) other than the bot's own, and for any `layout` key.
 */

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

// The bots live in shared/src (this folder re-exports them), so the spy goes on the shared module.
vi.mock('../../../shared/src/bot/bot.strategy', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../shared/src/bot/bot.strategy')>();
  return { ...real, chooseCall: vi.fn(real.chooseCall) };
});

import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { BotAgent } from './bot.agent';
import { InProcessHub } from './bot.inprocess';
import { BotPool } from './bot.pool';
import { BotService } from './bot.service';
import { simulateGame } from './bot.sim';
import { chooseCall, seededRng, uncalledNumbers } from './bot.strategy';

const spy = vi.mocked(chooseCall);

interface Found {
  boards: unknown[][];
  layoutKeys: string[];
}

/** Every 25-entry array and every key named like a layout, anywhere in the value. */
function deepSearch(value: unknown, path = '$', found: Found = { boards: [], layoutKeys: [] }): Found {
  if (Array.isArray(value)) {
    if (value.length === 25) found.boards.push(value);
    value.forEach((v, i) => deepSearch(v, `${path}[${i}]`, found));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/layout|board/i.test(k) && k !== 'yourLayout') found.layoutKeys.push(`${path}.${k}`);
      deepSearch(v, `${path}.${k}`, found);
    }
  }
  return found;
}

/** Asserts each recorded strategy input holds no board but the caller's own. */
function expectOnlyOwnBoards(ownLayout: (selfId: string) => readonly (number | null)[]) {
  expect(spy.mock.calls.length).toBeGreaterThan(0);
  for (const [view, selfId] of spy.mock.calls) {
    const found = deepSearch(view);
    expect(found.layoutKeys).toEqual([]);
    const own = ownLayout(selfId);
    expect(found.boards.length).toBe(1);
    expect(found.boards[0]).toEqual(own);
    expect(view.yourLayout).toEqual(own);
    // Opponents appear only with public fields.
    for (const p of view.players) expect(p).not.toHaveProperty('layout');
  }
}

let hub: InProcessHub;

beforeEach(() => {
  spy.mockClear();
});

describe('information boundary on the real engine', () => {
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

  it('across a whole game, no bot ever receives another player\'s layout', async () => {
    const party = gameEngine.createParty('human', 'Human', 'admin');
    const room = party.roomCode;
    const human = new BotAgent({
      seat: hub.seat(room, 'human'),
      level: 'easy',
      rng: seededRng(11),
      displayName: 'Human',
      thinkMs: [100, 100],
      // Scripted human: its own picker, so every strategy call below is a bot's.
      chooser: (v, _id, rng) => { const left = uncalledNumbers(v.calledNumbers); return left[Math.floor(rng() * left.length)]; },
      startWhenPlayers: 3,
    });
    await human.start();
    const pool = new BotPool({ seed: 13, thinkMs: [100, 300] });
    pool.acquire(room, { seat: hub.seat(room, 'bot-hard'), level: 'hard' });
    pool.acquire(room, { seat: hub.seat(room, 'bot-normal'), level: 'normal' });

    // Snapshot every layout while the party lives, to compare against after the game.
    const layouts = new Map<string, readonly (number | null)[]>();
    for (let t = 0; t < 120_000 && party.status !== 'finished'; t += 100) {
      for (const p of party.players.values()) if (p.layout.length === 25) layouts.set(p.userId, [...p.layout]);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(party.status).toBe('finished');
    expect(new Set(spy.mock.calls.map((c) => c[1]))).toEqual(new Set(['bot-hard', 'bot-normal']));
    // The three boards differ, so "only my own board" is a real check.
    expect(new Set([...layouts.values()].map((l) => l.join(','))).size).toBe(3);
    expectOnlyOwnBoards((id) => layouts.get(id)!);
  });
});

describe('information boundary in the product (bot service + addBot)', () => {
  let service: BotService;

  beforeEach(() => {
    vi.useFakeTimers();
    gameEngine.onStateChange(() => {});
    gameEngine.onPartyClosed(() => {});
    gameEngine.onPlayerRemoved(() => {});
    service = new BotService({ seed: 21, thinkMs: [100, 300], log: () => {} });
  });

  afterEach(() => {
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    service.shutdown();
    gameEngine.stopAllTimers();
    vi.useRealTimers();
  });

  it('bots added by the host see only their own board across a whole game with two people', async () => {
    const party = gameEngine.createParty('host', 'Host', 'admin');
    const room = party.roomCode;
    gameEngine.joinParty(room, 'p2', 'P2', 'player');
    const bots = (['easy', 'normal', 'hard'] as const).map((level) => gameEngine.addBot(room, 'host', level).botUserId);
    const identity = Array.from({ length: 25 }, (_, i) => i + 1);
    for (const [id, layout] of [['host', identity], ['p2', [...identity].reverse()]] as const) {
      gameEngine.setLayout(room, id, [...layout]);
      gameEngine.setReady(room, id);
    }
    gameEngine.publishStateChange(party);
    await vi.advanceTimersByTimeAsync(100);
    gameEngine.startGame(room, 'host');
    gameEngine.publishStateChange(party);

    const layouts = new Map<string, readonly (number | null)[]>();
    for (let t = 0; t < 120_000 && party.status === 'in_progress'; t += 100) {
      for (const p of party.players.values()) if (p.layout.length === 25) layouts.set(p.userId, [...p.layout]);
      const turn = party.turnOrder[party.currentTurnIndex];
      if (turn === 'host' || turn === 'p2') {
        gameEngine.callNumber(room, turn, uncalledNumbers(party.calledNumbers)[0]);
        gameEngine.publishStateChange(party);
      }
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(party.status).toBe('finished');
    expect(new Set(spy.mock.calls.map((c) => c[1]))).toEqual(new Set(bots));
    expect(new Set([...layouts.values()].map((l) => l.join(','))).size).toBe(5);
    expectOnlyOwnBoards((id) => layouts.get(id)!);
  });
});

describe('information boundary in the pure simulator', () => {
  it('bots at every level only ever see their own layout', () => {
    for (let seed = 0; seed < 20; seed++) {
      spy.mockClear();
      const rng = seededRng(seed);
      const result = simulateGame(
        [{ kind: 'bot', level: 'hard' }, { kind: 'lazy' }, { kind: 'bot', level: 'normal' }, { kind: 'random' }, { kind: 'bot', level: 'easy' }],
        rng
      );
      expectOnlyOwnBoards((id) => result.layouts[Number(id.replace(/\D/g, ''))]);
    }
  });
});

describe('the leak detector itself', () => {
  it('flags an opponent board smuggled into the input, however deep', () => {
    const own = Array.from({ length: 25 }, (_, i) => i + 1);
    const theirs = [...own].reverse();
    const leaky = { yourLayout: own, calledNumbers: [], calls: [], players: [{ userId: 'opp', linesCompleted: 0, quit: false, extra: { cells: theirs } }] };
    expect(deepSearch(leaky).boards).toHaveLength(2);
    expect(deepSearch({ ...leaky, players: [{ userId: 'opp', layout: [] }] }).layoutKeys).toEqual(['$.players[0].layout']);
  });
});
