/**
 * Elastic bot pool: "one brain, many games".
 *
 * The brain (bot.strategy.ts) is stateless and shared. What the pool hands
 * out are bot instances: an id, an RNG, and a `BotAgent` bound to one seat.
 * Each costs a few hundred bytes and at most one pending timer, so scaling
 * is just creating and dropping objects in this process.
 *
 * - One warm, idle "house bot" is always kept, so the first practice game
 *   starts without any setup.
 * - `acquire(gameId, ...)` binds the warm bot (or a fresh one) to a seat in
 *   that game and refills the warm slot. A game may hold several bots.
 * - `release(gameId)` stops that game's bots; the pool falls back to just
 *   the warm bot. Bots also release their game themselves when it finishes
 *   or the room closes (`autoRelease`, on by default).
 * - Past `maxActive` concurrent bots, `acquire` throws `BotPoolFullError`
 *   with a message fit to show a player.
 */
import { BotAgent, Chooser } from './bot.agent';
import { BotSeat } from './bot.adapter';
import { Level, Rng, seededRng } from './bot.strategy';

export class BotPoolFullError extends Error {
  constructor(readonly maxActive: number) {
    super(`All practice bots are busy right now (${maxActive} games). Try again in a minute.`);
  }
}

export class BotPoolClosedError extends Error {
  constructor() {
    super('The bot pool is shut down.');
  }
}

export interface BotPoolOptions {
  /** Most bots playing at once. Default 50. */
  maxActive?: number;
  /** Idle bots kept warm. Default 1 (the house bot). */
  warm?: number;
  /** Think delay for every bot this pool spawns. */
  thinkMs?: readonly [number, number];
  /** Stop and drop a game's bots when it finishes or closes. Default true. */
  autoRelease?: boolean;
  /**
   * With autoRelease, a bot whose game finished first gives its seat back
   * (default true). The product passes false: the engine drops bot seats
   * when the room goes back to setup, so the results screen can still name
   * a bot that won.
   */
  leaveOnFinish?: boolean;
  /** Base seed; each instance gets its own stream. Default: random. */
  seed?: number;
  /** Called after every size change (for the demo's log). */
  onChange?: (metrics: BotPoolMetrics) => void;
  log?: (message: string) => void;
}

export interface AcquireOptions {
  seat: BotSeat;
  level: Level;
  displayName?: string;
  chooser?: Chooser;
  /** A fixed board (see BotAgentOptions.layout). */
  layout?: readonly number[];
}

export interface BotPoolMetrics {
  /** Bots bound to a game right now. */
  active: number;
  /** Warm, unbound bots. */
  idle: number;
  /** active + idle. */
  size: number;
  /** Highest `active` seen. */
  peak: number;
  /** Instances ever created (warm ones included). */
  spawned: number;
  /** Bots torn down after their game. */
  released: number;
  /** Acquires refused by the cap. */
  refused: number;
  /** Games with at least one bot. */
  games: number;
}

interface BotInstance {
  id: string;
  rng: Rng;
  agent: BotAgent | null;
}

export class BotPool {
  private readonly maxActive: number;
  private readonly warmTarget: number;
  private readonly autoRelease: boolean;
  private readonly leaveOnFinish: boolean;
  private readonly baseSeed: number;
  private readonly idle: BotInstance[] = [];
  private readonly games = new Map<string, BotInstance[]>();
  private activeCount = 0;
  private closed = false;
  private stats = { peak: 0, spawned: 0, released: 0, refused: 0 };

  constructor(private readonly options: BotPoolOptions = {}) {
    this.maxActive = options.maxActive ?? 50;
    this.warmTarget = options.warm ?? 1;
    this.autoRelease = options.autoRelease ?? true;
    this.leaveOnFinish = options.leaveOnFinish ?? true;
    this.baseSeed = options.seed ?? Math.floor(Math.random() * 2 ** 31);
    this.refillWarm();
  }

  /** Throws what `acquire` would throw if called now (and counts a refusal), without taking a bot. */
  assertCapacity(): void {
    if (this.closed) throw new BotPoolClosedError();
    if (this.activeCount >= this.maxActive) {
      this.stats.refused++;
      throw new BotPoolFullError(this.maxActive);
    }
  }

  acquire(gameId: string, opts: AcquireOptions): BotAgent {
    this.assertCapacity();
    const instance = this.idle.pop() ?? this.spawn();
    const agent = new BotAgent({
      seat: opts.seat,
      level: opts.level,
      rng: instance.rng,
      displayName: opts.displayName ?? `Bot (${opts.level})`,
      thinkMs: this.options.thinkMs,
      chooser: opts.chooser,
      layout: opts.layout,
      log: this.options.log,
      onFinished: (_agent, snapshot) => {
        if (!this.autoRelease) return;
        // Game over but the room is still open: give the seat back first, so
        // a host restart is not stuck waiting for a bot that will never ready.
        if (snapshot && this.leaveOnFinish) void this.leaveThenRelease(gameId, instance, opts.seat);
        else this.releaseInstance(gameId, instance);
      },
    });
    instance.agent = agent;
    const list = this.games.get(gameId) ?? [];
    list.push(instance);
    this.games.set(gameId, list);
    this.activeCount++;
    this.stats.peak = Math.max(this.stats.peak, this.activeCount);
    this.refillWarm();
    this.changed();
    agent.start().catch((err) => {
      this.options.log?.(`[pool] bot ${instance.id} could not join ${gameId}: ${(err as Error).message}`);
      this.releaseInstance(gameId, instance);
    });
    return agent;
  }

  /** Stops and drops every bot in this game. Safe to call twice, or for a game with no bots. */
  release(gameId: string): number {
    const list = this.games.get(gameId);
    if (!list) return 0;
    this.games.delete(gameId);
    for (const instance of list) this.teardown(instance);
    this.trimWarm();
    this.changed();
    return list.length;
  }

  /** Stops and drops the one bot playing `userId` in this game (kicked, or its seat removed). Returns whether there was one. */
  releaseSeat(gameId: string, userId: string): boolean {
    const instance = this.games.get(gameId)?.find((i) => i.agent?.userId === userId);
    if (!instance) return false;
    this.releaseInstance(gameId, instance);
    return true;
  }

  /** Whether a bot is playing `userId` in this game right now. */
  hasSeat(gameId: string, userId: string): boolean {
    return !!this.games.get(gameId)?.some((i) => i.agent?.userId === userId);
  }

  /** Stops every bot and drops the warm one too. No timers survive. */
  shutdown(): void {
    this.closed = true;
    for (const gameId of [...this.games.keys()]) this.release(gameId);
    this.idle.length = 0;
    this.changed();
  }

  metrics(): BotPoolMetrics {
    return {
      active: this.activeCount,
      idle: this.idle.length,
      size: this.activeCount + this.idle.length,
      peak: this.stats.peak,
      spawned: this.stats.spawned,
      released: this.stats.released,
      refused: this.stats.refused,
      games: this.games.size,
    };
  }

  /** Agents currently bound (for leak checks). */
  agents(): BotAgent[] {
    return [...this.games.values()].flat().map((i) => i.agent!).filter(Boolean);
  }

  private async leaveThenRelease(gameId: string, instance: BotInstance, seat: BotSeat): Promise<void> {
    try {
      await seat.leave();
    } catch (err) {
      this.options.log?.(`[pool] bot ${instance.id} could not leave ${gameId}: ${(err as Error).message}`);
    }
    this.releaseInstance(gameId, instance);
  }

  private releaseInstance(gameId: string, instance: BotInstance): void {
    const list = this.games.get(gameId);
    if (!list || !list.includes(instance)) return;
    list.splice(list.indexOf(instance), 1);
    if (list.length === 0) this.games.delete(gameId);
    this.teardown(instance);
    this.trimWarm();
    this.changed();
  }

  private teardown(instance: BotInstance): void {
    instance.agent?.stop();
    instance.agent = null;
    this.activeCount--;
    this.stats.released++;
  }

  private spawn(): BotInstance {
    this.stats.spawned++;
    return { id: `bot-${this.stats.spawned}`, rng: seededRng(this.baseSeed + this.stats.spawned * 7919), agent: null };
  }

  private refillWarm(): void {
    if (this.closed) return;
    while (this.idle.length < this.warmTarget) this.idle.push(this.spawn());
  }

  /** Released instances are not recycled (fresh RNG stream each game); keep exactly the warm target idle. */
  private trimWarm(): void {
    this.idle.length = Math.min(this.idle.length, this.warmTarget);
    this.refillWarm();
  }

  private changed(): void {
    try {
      this.options.onChange?.(this.metrics());
    } catch {
      // a logging hook must never break the pool
    }
  }
}
