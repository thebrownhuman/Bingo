/**
 * Practice bots in the product: one pool and one in-process hub per server,
 * wired into the game engine.
 *
 * - The engine's `addBot` (and a room restored mid-game) asks the service,
 *   as the engine's `BotDriver`, to play a seat; the pool binds an agent to it.
 * - A bot acts through `InProcessSeat`, i.e. the same engine calls a
 *   player's socket makes, then `gameEngine.publishStateChange`: humans get
 *   the usual broadcast, and the bots hear the change back as an engine
 *   observer. Bots therefore see every change (human calls, timer
 *   auto-calls, kicks, closes), and they only ever read
 *   `gameEngine.toPublicState(party, botUserId)` through their seat.
 * - Releases: a kicked or removed bot seat frees its agent at once; a closed
 *   room frees all of its agents; a finished game frees them too (the seats
 *   stay on the results screen; Play again binds a bot to each one again, at
 *   the same level). A room idle in setup sends its bots away (the engine's
 *   `sweepIdleSetupBots`), which frees them as removed seats.
 *
 * Observer callbacks are deferred to a microtask, so a bot never acts in the
 * middle of another handler's engine call.
 */
import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { BotLevel } from '../types';
import { PRODUCT_THINK_MS } from './bot.agent';
import { InProcessHub } from './bot.inprocess';
import { AcquireOptions, BotPool, BotPoolMetrics } from './bot.pool';
import { dailyBotCall, dailyPlan } from '../daily/daily.seed';

/**
 * The daily seed's secret (server/src/daily/daily.secret.ts). It comes from
 * the server's environment, so the server plugs it in at load
 * (server/src/game/engine.ports.ts); until then it is '', as in dev and tests.
 */
let dailySecretOf: () => string = () => '';

export function setDailySecretSource(source: () => string): void {
  dailySecretOf = source;
}

/** Most bots playing at once on this server (product decision: 50 on the NUC). */
export const BOT_POOL_CAP = 50;

export interface BotServiceOptions {
  maxActive?: number;
  thinkMs?: readonly [number, number];
  seed?: number;
  log?: (message: string) => void;
}

/**
 * A daily challenge seat plays the day's seeded board and calls from the
 * day's seeded streams (see daily.seed.ts); any other seat plays as usual.
 */
function dailyBot(roomCode: string, userId: string): Partial<AcquireOptions> {
  const daily = partyStore.get(roomCode)?.daily;
  const seat = daily?.bots.find((b) => b.userId === userId);
  if (!daily || !seat) return {};
  const plan = dailyPlan(daily.day, dailySecretOf()).bots.find((b) => b.seat === seat.seat);
  if (!plan) return {};
  return {
    layout: plan.layout,
    chooser: (view, selfId) => dailyBotCall(view, selfId, seat.level, daily.seed, seat.seat),
  };
}

export class BotService {
  readonly pool: BotPool;
  readonly hub: InProcessHub;
  private readonly pending = new Set<string>();
  private readonly unsubscribe: () => void;
  private readonly removeDriver: () => void;
  private readonly log: (message: string) => void;
  private lastLogged = { peak: 0, refused: 0 };
  private stopped = false;

  constructor(options: BotServiceOptions = {}) {
    this.log = options.log ?? ((m) => console.log(m));
    this.hub = new InProcessHub({ afterAction: (roomCode) => this.afterBotAction(roomCode) });
    this.pool = new BotPool({
      maxActive: options.maxActive ?? BOT_POOL_CAP,
      thinkMs: options.thinkMs ?? PRODUCT_THINK_MS,
      seed: options.seed,
      leaveOnFinish: false,
      log: (m) => this.log(m),
      onChange: (m) => this.logMetrics(m),
    });
    this.unsubscribe = gameEngine.subscribe({
      stateChange: (party) => this.schedule(party.roomCode),
      partyClosed: (roomCode) => {
        this.pool.release(roomCode);
        this.schedule(roomCode);
      },
      playerRemoved: (roomCode, userId) => {
        this.pool.releaseSeat(roomCode, userId);
        this.schedule(roomCode);
      },
    });
    this.removeDriver = gameEngine.setBotDriver({
      assertCapacity: () => this.pool.assertCapacity(),
      attach: (roomCode: string, userId: string, level: BotLevel) => {
        this.pool.acquire(roomCode, { seat: this.hub.seat(roomCode, userId, level), level, ...dailyBot(roomCode, userId) });
      },
      isPlaying: (roomCode: string, userId: string) => this.pool.hasSeat(roomCode, userId),
    });
  }

  metrics(): BotPoolMetrics {
    return this.pool.metrics();
  }

  /** Stops every bot and unhooks from the engine. Safe to call twice. */
  shutdown(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.unsubscribe();
    this.removeDriver();
    this.pool.shutdown();
    this.hub.detach();
    this.pending.clear();
  }

  /** A bot acted: tell everyone the way a socket handler does. */
  private afterBotAction(roomCode: string): void {
    const party = partyStore.get(roomCode);
    if (party) gameEngine.publishStateChange(party);
    else this.schedule(roomCode);
  }

  /** Lets the room's bots look again, once, after the current engine call has finished. */
  private schedule(roomCode: string): void {
    if (this.stopped || this.pending.has(roomCode)) return;
    this.pending.add(roomCode);
    queueMicrotask(() => {
      if (!this.pending.delete(roomCode) || this.stopped) return;
      this.hub.publish(roomCode);
    });
  }

  /** One line when the pool reaches a new peak or refuses a bot, so ops can see the load. */
  private logMetrics(m: BotPoolMetrics): void {
    if (m.peak > this.lastLogged.peak || m.refused > this.lastLogged.refused) {
      this.lastLogged = { peak: m.peak, refused: m.refused };
      this.log(`[bots] active ${m.active}, peak ${m.peak}, refused ${m.refused}, games ${m.games}`);
    }
  }
}
