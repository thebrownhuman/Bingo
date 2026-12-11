/**
 * One bot playing one seat. Lightweight: a seat adapter, a level, an RNG and
 * at most one pending "thinking" timer. All the thinking itself is the
 * shared, stateless strategy module (the "one brain").
 *
 * Lifecycle: start() joins, arranges a board and readies up; from then on
 * every room change is a chance to act. On its turn it waits a human-like
 * think delay, re-reads the room (anything may have changed meanwhile), and
 * calls. If the room goes back to setup ("play again") it re-arranges and
 * readies again. When the game finishes or the room closes it stops itself
 * and reports through `onFinished`. stop() is idempotent and leaves no timer
 * or subscription behind.
 */
import { BotSeat, SeatSnapshot } from './bot.adapter';
import { BotView, Level, LayoutStyle, Rng, chooseCall, chooseLayout } from './bot.strategy';

export type Chooser = (view: BotView, rng: Rng) => number;

export interface BotAgentOptions {
  seat: BotSeat;
  level: Level;
  rng: Rng;
  displayName: string;
  /** Think delay range in ms; product ~[800, 2500], tests [0, 0]. */
  thinkMs?: readonly [number, number];
  layoutStyle?: LayoutStyle;
  /** Overrides the strategy (the demo's scripted "humans" use this). */
  chooser?: Chooser;
  /** Scripted host only: start once this many players are all ready. Real bots never host. */
  startWhenPlayers?: number;
  /** Keep playing after "play again" instead of stopping when the game finishes. */
  stayForRematch?: boolean;
  onFinished?: (agent: BotAgent, snapshot: SeatSnapshot) => void;
  log?: (message: string) => void;
}

export type AgentState = 'new' | 'running' | 'stopped';

export const PRODUCT_THINK_MS: readonly [number, number] = [800, 2500];

export class BotAgent {
  state: AgentState = 'new';
  calls = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private busy = false;

  constructor(readonly options: BotAgentOptions) {}

  get userId(): string {
    return this.options.seat.userId;
  }

  get roomCode(): string {
    return this.options.seat.roomCode;
  }

  /** True while a think timer is pending (for leak checks). */
  get thinking(): boolean {
    return this.timer !== null;
  }

  async start(): Promise<void> {
    if (this.state !== 'new') return;
    this.state = 'running';
    const { seat, displayName } = this.options;
    await seat.join(displayName);
    if (this.state !== 'running') return;
    this.unsubscribe = seat.subscribe((s) => this.react(s));
    this.react(seat.snapshot());
  }

  stop(): void {
    if (this.state === 'stopped') return;
    this.state = 'stopped';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private react(s: SeatSnapshot): void {
    if (this.state !== 'running' || this.busy) return;
    if (s.status === 'closed' || (s.status === 'finished' && !this.options.stayForRematch)) {
      this.stop();
      this.options.onFinished?.(this, s);
      return;
    }
    if (s.status === 'setup') {
      void this.prepare(s);
      return;
    }
    if (s.status === 'in_progress' && s.turnUserId === this.userId && !this.timer) {
      const [min, max] = this.options.thinkMs ?? PRODUCT_THINK_MS;
      const delay = min + this.options.rng() * Math.max(0, max - min);
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.takeTurn();
      }, delay);
    }
  }

  /** Arrange and ready up (again after a rematch); the scripted host also starts. */
  private async prepare(s: SeatSnapshot): Promise<void> {
    const { seat } = this.options;
    this.busy = true;
    try {
      if (!s.ready) {
        await seat.setLayout(chooseLayout(this.options.rng, this.options.layoutStyle ?? 'exploit'));
        await seat.ready();
      }
      const now = seat.snapshot();
      const want = this.options.startWhenPlayers;
      if (
        want !== undefined &&
        now.status === 'setup' &&
        now.adminUserId === this.userId &&
        now.opponents.length + 1 >= want &&
        now.opponents.every((o) => o.ready)
      ) {
        await seat.start();
      }
    } catch (err) {
      this.options.log?.(`[bot ${this.userId}] setup step failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
    if (this.state === 'running') {
      const after = seat.snapshot();
      if (after.status !== 'setup') this.react(after); // the game may have started while we were busy
    }
  }

  private async takeTurn(): Promise<void> {
    if (this.state !== 'running') return;
    const { seat, level, rng, chooser } = this.options;
    const s = seat.snapshot();
    if (s.status !== 'in_progress' || s.turnUserId !== this.userId || !s.layout) {
      this.react(s);
      return;
    }
    const view: BotView = {
      selfId: this.userId,
      layout: s.layout,
      called: s.calledNumbers,
      calls: s.calls,
      opponentIds: s.opponents.filter((o) => !o.quit).map((o) => o.userId),
      opponentLines: Object.fromEntries(s.opponents.map((o) => [o.userId, o.linesCompleted])),
    };
    const n = chooser ? chooser(view, rng) : chooseCall(view, level, rng);
    try {
      this.calls++;
      await seat.call(n);
    } catch (err) {
      // Lost a race (an auto-call, a quit): the next room change re-arms us.
      this.options.log?.(`[bot ${this.userId}] call ${n} refused: ${(err as Error).message}`);
    }
    if (this.state === 'running') this.react(seat.snapshot());
  }
}
