import { monitorEventLoopDelay, performance } from 'perf_hooks';
import { gameEngine, timing } from '../game/game.engine';
import { partyStore } from '../party/party.store';

/** Stalls shorter than this are ordinary jitter and earn no credit. */
export const STALL_CREDIT_THRESHOLD_MS = 1_000;

/** Worst event-loop delay seen since the last reset, in ms. */
export interface LoopDelaySource {
  maxMs(): number;
  reset(): void;
  stop(): void;
}

/** perf_hooks.monitorEventLoopDelay: also catches a stall inside a watchdog tick, which the tick gap alone can hide. */
export function eventLoopDelaySource(resolutionMs = 20): LoopDelaySource {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  histogram.enable();
  return {
    // Empty histogram reports a huge sentinel min and max 0; max is in ns.
    maxMs: () => histogram.max / 1e6,
    reset: () => histogram.reset(),
    stop: () => histogram.disable(),
  };
}

/**
 * Measures time the server itself lost to an event-loop stall (GC, a slow
 * disk call, a CPU burst) between watchdog ticks: how late the tick ran, or
 * the worst loop delay seen, whichever is larger. The gap is read from a
 * monotonic clock, so a wall-clock step (NTP, a manual change) never reads
 * as a stall.
 */
export class StallDetector {
  private lastTick: number;

  constructor(
    private readonly intervalMs: number,
    private readonly loopDelay: LoopDelaySource | null = null,
    private readonly now: () => number = () => performance.now()
  ) {
    this.lastTick = now();
  }

  /** Milliseconds lost since the last sample, or 0 when under the threshold. */
  sample(): number {
    const now = this.now();
    const late = now - this.lastTick - this.intervalMs;
    this.lastTick = now;
    let lag = 0;
    if (this.loopDelay) {
      lag = this.loopDelay.maxMs();
      this.loopDelay.reset();
    }
    const lost = Math.max(late, lag);
    return lost >= STALL_CREDIT_THRESHOLD_MS ? Math.round(lost) : 0;
  }
}

/**
 * Pushes every human player's last-heard time forward by the stall, capped
 * at now. Pings that arrived during the stall sit in the socket queue until
 * after this tick runs (timers run before I/O), so without the credit every
 * player looks silent for the whole stall and gets marked disconnected, then
 * away, then auto-called. A player who really is gone still goes stale, only
 * `lostMs` later. Finished parties are credited too: Play again drops
 * players whose heartbeat looks stale.
 */
export function creditStall(lostMs: number, now: number = Date.now()): void {
  if (lostMs <= 0) return;
  for (const party of partyStore.all()) {
    for (const player of party.players.values()) {
      if (player.bot) continue;
      player.lastSeenAt = Math.min(now, player.lastSeenAt + lostMs);
    }
  }
}

export interface PresenceWatchdogOptions {
  /** Defaults to a real monitorEventLoopDelay histogram; tests pass a fake or null. */
  loopDelay?: LoopDelaySource | null;
  /** Monotonic clock for the tick gap. Defaults to performance.now; fake-timer tests pass their own. */
  monotonicNow?: () => number;
  log?: (message: string) => void;
}

/**
 * Backstop for the case a socket never fires "disconnect" in a timely way —
 * a phone locking its screen, for instance, can leave the underlying
 * connection half-open for a long time. Runs continuously so a stale player
 * gets marked disconnected (and after the grace, away mid-game or removed in
 * setup, same as a real disconnect) even though no socket-level event ever
 * told us they left. Time lost to a server-side stall is credited first, so
 * a stall never shows up as everyone disconnecting.
 *
 * Returns a function that stops it.
 */
export function startPresenceWatchdog(intervalMs: number, options: PresenceWatchdogOptions = {}): () => void {
  const loopDelay = options.loopDelay === undefined ? eventLoopDelaySource() : options.loopDelay;
  const log = options.log ?? ((message: string) => console.warn(message));
  const stalls = new StallDetector(intervalMs, loopDelay, options.monotonicNow);
  const timer = setInterval(() => {
    try {
      const lost = stalls.sample();
      if (lost > 0) {
        creditStall(lost);
        log(`[presence] event loop stalled for about ${lost} ms; not counting it against players' heartbeats`);
      }
      // Idle finished parties are closed here too, so abandoned results
      // screens don't pile up in memory.
      gameEngine.sweepFinishedParties();
      // Bots in rooms left idle in setup give their pool slots back.
      gameEngine.sweepIdleSetupBots();
      for (const party of partyStore.all()) {
        if (party.status === 'finished') continue;
        for (const player of party.players.values()) {
          // Bots have no socket or heartbeat: they are always connected.
          if (player.quit || !player.connected || player.bot) continue;
          if (Date.now() - player.lastSeenAt <= timing.heartbeatTimeoutMs) continue;

          gameEngine.handleDisconnect(party.roomCode, player.userId, (resolvedParty) => gameEngine.publishStateChange(resolvedParty));
          gameEngine.publishStateChange(party);
        }
      }
    } catch (err) {
      console.error('[socket] presence watchdog failed:', err);
    }
  }, intervalMs);
  return () => {
    clearInterval(timer);
    loopDelay?.stop();
  };
}
