/**
 * `npm run bot:demo`: 10 games at once on the real engine, in one process.
 * Each game has a scripted "human" host (low-first or random caller) and one
 * or two pooled bots at different levels. Logs the pool growing from the
 * single warm bot to 10+ and back, each game's winner, and final metrics.
 *
 * The entry script points BINGO_PLAYERS_DIR at an empty temp dir before
 * anything loads userStore, and every seat id is made up, so recordGame
 * finds no account and writes nothing: real data is never touched.
 */
import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { BotAgent, Chooser } from './bot.agent';
import { InProcessHub } from './bot.inprocess';
import { BotPool, BotPoolMetrics } from './bot.pool';
import { Level, seededRng, uncalledNumbers } from './bot.strategy';

const lowFirst: Chooser = (view) => uncalledNumbers(view.calledNumbers)[0];
const randomCaller: Chooser = (view, _selfId, rng) => {
  const left = uncalledNumbers(view.calledNumbers);
  return left[Math.floor(rng() * left.length)];
};

interface GamePlan {
  human: 'lowFirst' | 'random';
  bots: Level[];
}

const PLANS: GamePlan[] = [
  { human: 'lowFirst', bots: ['easy'] },
  { human: 'random', bots: ['normal'] },
  { human: 'lowFirst', bots: ['hard'] },
  { human: 'random', bots: ['easy', 'hard'] },
  { human: 'lowFirst', bots: ['normal', 'hard'] },
  { human: 'random', bots: ['hard'] },
  { human: 'lowFirst', bots: ['normal'] },
  { human: 'random', bots: ['easy', 'normal'] },
  { human: 'lowFirst', bots: ['hard', 'hard'] },
  { human: 'random', bots: ['easy'] },
];

export async function runDemo(log: (line: string) => void = console.log): Promise<{ ok: boolean }> {
  const t0 = Date.now();
  const ts = () => `t=${((Date.now() - t0) / 1000).toFixed(1).padStart(4)}s`;
  const hub = new InProcessHub();
  hub.attachToEngine();

  let lastSize = -1;
  const onChange = (m: BotPoolMetrics) => {
    if (m.size === lastSize) return;
    lastSize = m.size;
    log(`${ts()}  pool size ${String(m.size).padStart(2)}  (active ${m.active}, idle ${m.idle})  ${'#'.repeat(m.size)}`);
  };
  const pool = new BotPool({ seed: 2026, thinkMs: [150, 450], maxActive: 50, onChange });
  log(`${ts()}  pool ready with ${pool.metrics().size} warm house bot`);

  const names = new Map<string, string>();
  const results: Promise<string>[] = [];

  for (let g = 0; g < PLANS.length; g++) {
    const plan = PLANS[g];
    const humanId = `demo-human-${g}`;
    const party = gameEngine.createParty(humanId, `Human ${g}`, 'player');
    const room = party.roomCode;
    names.set(humanId, `human(${plan.human})`);
    const rng = seededRng(100 + g);
    const finished = new Promise<string>((resolve) => {
      const human = new BotAgent({
        seat: hub.seat(room, humanId),
        level: 'easy',
        rng,
        displayName: `Human ${g}`,
        thinkMs: [200, 500],
        layoutStyle: 'random', // a human's own board, not the bot's tuned one
        chooser: plan.human === 'lowFirst' ? lowFirst : randomCaller,
        startWhenPlayers: 1 + plan.bots.length,
        onFinished: (_agent, s) => {
          const winners = (s?.winnerUserIds ?? []).map((id) => names.get(id) ?? id).join(' + ') || '(none)';
          const line = `game ${String(g).padStart(2)} [${room}] ${plan.human.padEnd(8)} vs ${plan.bots.join('+').padEnd(11)} -> winner ${winners} after ${s?.calledNumbers.length ?? '?'} calls`;
          log(`${ts()}  ${line}`);
          resolve(line);
        },
      });
      void human.start();
    });
    results.push(finished);
    plan.bots.forEach((level, i) => {
      const botId = `demo-bot-${g}-${i}`;
      names.set(botId, `bot(${level})`);
      pool.acquire(room, { seat: hub.seat(room, botId), level, displayName: `Bot ${level}` });
    });
    await new Promise((r) => setTimeout(r, 200)); // stagger the starts a little, like real players
  }

  const lines = await Promise.all(results);
  // Give the pool's auto-release a tick, then clean up the finished rooms.
  await new Promise((r) => setTimeout(r, 50));
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  const m = pool.metrics();
  log('');
  log('Results:');
  for (const line of lines) log(`  ${line}`);
  log('');
  log(`Final pool metrics: ${JSON.stringify(m)}`);
  const leaks = { agents: pool.agents().length, hubListeners: hub.listenerCount(), rooms: partyStore.all().length };
  log(`Leak check: ${JSON.stringify(leaks)}`);
  pool.shutdown();
  gameEngine.stopAllTimers();
  log(`${ts()}  done`);
  const ok = m.size === 1 && m.active === 0 && leaks.agents === 0 && leaks.hubListeners === 0 && leaks.rooms === 0;
  return { ok };
}
