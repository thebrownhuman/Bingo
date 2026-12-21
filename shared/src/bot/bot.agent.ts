/**
 * One bot playing one seat. Lightweight: a seat adapter, a level, an RNG and
 * at most one pending "thinking" timer. All the thinking itself is the
 * shared, stateless strategy module (the "one brain").
 *
 * Lifecycle: start() joins, arranges a board and readies up; from then on
 * every room change is a chance to act. On its turn it waits a human-like
 * think delay, re-reads the room (anything may have changed meanwhile), and
 * calls. If the room goes back to setup ("play again") it re-arranges and
 * readies again. While in setup, if a bot joins or leaves and the board
 * style for this level changes with it (see layoutStyleFor), it un-readies,
 * re-arranges and readies again. When the game finishes or the room closes it stops itself
 * and reports through `onFinished`. stop() is idempotent and leaves no timer
 * or subscription behind.
 */
import { BotPublicState, BotSeat } from './bot.adapter';
import { BotView, Level, LayoutStyle, Rng, chooseCall, chooseLayout, layoutStyleFor } from './bot.strategy';
import { BOT_SPEED_FACTOR, botSpeedOf } from '../party/room.settings';
import { boardSizeOf } from '../game/board.util';
import { patternOf } from '../game/win.pattern';
import type { WinPattern } from '../types';

/** Picks a number from the same public view the strategy gets. */
export type Chooser = (view: BotView, selfId: string, rng: Rng) => number;

export interface BotAgentOptions {
  seat: BotSeat;
  level: Level;
  rng: Rng;
  displayName: string;
  /** Think delay range in ms; product ~[800, 2500], tests [0, 0]. The room's bot speed scales it. */
  thinkMs?: readonly [number, number];
  /** Board style; by default from the level and who else is seated (see layoutStyleFor). */
  layoutStyle?: LayoutStyle;
  /** Overrides the strategy (the demo's scripted "humans" and the daily challenge use this). */
  chooser?: Chooser;
  /** A fixed board to play instead of arranging one (the daily challenge's seeded boards). */
  layout?: readonly number[];
  /** Scripted host only: start once this many players are all ready. Real bots never host. */
  startWhenPlayers?: number;
  /** Keep playing after "play again" instead of stopping when the game finishes. */
  stayForRematch?: boolean;
  /** `snapshot` is null when the room closed or the seat was removed. */
  onFinished?: (agent: BotAgent, snapshot: BotPublicState | null) => void;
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
  /** Style of the board this agent last arranged; null until it arranges one. */
  private arrangedStyle: LayoutStyle | null = null;
  /** The pattern the board was arranged for: the host changing it re-arranges (early numbers go on the pattern). */
  private arrangedPattern: WinPattern | null = null;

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

  private me(s: BotPublicState) {
    return s.players.find((p) => p.userId === this.userId);
  }

  private react(s: BotPublicState | null): void {
    if (this.state !== 'running' || this.busy) return;
    if (s === null || (s.status === 'finished' && !this.options.stayForRematch)) {
      this.stop();
      this.options.onFinished?.(this, s);
      return;
    }
    if (s.status === 'setup') {
      void this.prepare(s);
      return;
    }
    // A null turnEndsAt mid-game means the game is paused (no person connected): wait, like a player would.
    if (s.status === 'in_progress' && s.currentTurnUserId === this.userId && s.turnEndsAt !== null && !this.timer) {
      const [min, max] = this.options.thinkMs ?? PRODUCT_THINK_MS;
      // The host's bot speed for this room scales the pace (normal: as is; a Speed room is always fast).
      const factor = BOT_SPEED_FACTOR[botSpeedOf(s.settings)] ?? 1;
      const delay = (min + this.options.rng() * Math.max(0, max - min)) * factor;
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.takeTurn();
      }, delay);
    }
  }

  /** Arrange and ready up (again after a rematch); the scripted host also starts. */
  private async prepare(s: BotPublicState): Promise<void> {
    const { seat } = this.options;
    this.busy = true;
    let failed = false;
    try {
      const style = this.styleFor(s);
      const ready = this.me(s)?.ready ?? false;
      // Re-arrange a board we arranged in a style that no longer fits who is seated.
      const pattern = patternOf(s.settings);
      const stale = ready && this.arrangedStyle !== null && (this.arrangedStyle !== style || this.arrangedPattern !== pattern);
      if (!ready || stale) {
        if (stale) await seat.unready();
        // The room's board size (a size change in setup un-readies everyone, so we re-arrange).
        await seat.setLayout(this.options.layout ? [...this.options.layout] : chooseLayout(this.options.rng, style, boardSizeOf(s.settings), pattern));
        this.arrangedStyle = style;
        this.arrangedPattern = pattern;
        await seat.ready();
      }
      const now = seat.snapshot();
      const want = this.options.startWhenPlayers;
      if (
        want !== undefined &&
        now !== null &&
        now.status === 'setup' &&
        now.adminUserId === this.userId &&
        now.players.length >= want &&
        now.players.every((p) => p.ready)
      ) {
        await seat.start();
      }
    } catch (err) {
      failed = true;
      this.options.log?.(`[bot ${this.userId}] setup step failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
    if (this.state === 'running') {
      const after = seat.snapshot();
      // The game may have started, or a bot joined or left, while we were busy
      // (after a failed step, wait for the next room change rather than retry at once).
      const restyle = !failed && after !== null && after.status === 'setup' && this.arrangedStyle !== null && (this.styleFor(after) !== this.arrangedStyle || patternOf(after.settings) !== this.arrangedPattern);
      if (after === null || after.status !== 'setup' || restyle) this.react(after);
    }
  }

  /** The board style to play from who is seated now. */
  private styleFor(s: BotPublicState): LayoutStyle {
    const opponentIsBot = s.players.filter((p) => p.userId !== this.userId).map((p) => p.bot !== null);
    return this.options.layoutStyle ?? layoutStyleFor(this.options.level, opponentIsBot);
  }

  private async takeTurn(): Promise<void> {
    if (this.state !== 'running') return;
    const { seat, level, rng, chooser } = this.options;
    const s = seat.snapshot();
    if (
      s === null ||
      s.status !== 'in_progress' ||
      s.currentTurnUserId !== this.userId ||
      s.turnEndsAt === null ||
      s.yourLayout.some((n) => n === null)
    ) {
      this.react(s);
      return;
    }
    // The strategy gets the public state as is: nothing is added to it.
    const n = chooser ? chooser(s, this.userId, rng) : chooseCall(s, this.userId, level, rng);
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
