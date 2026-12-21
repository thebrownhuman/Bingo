import { DestroyRef, Signal, computed, effect, inject, signal, untracked } from '@angular/core';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { EffectsSettingsService } from '../../core/effects-settings.service';
import { HAPTIC_TICK_SECOND, OneAway, RivalWatch, WARM_SECONDS, newLines, oneAway, rivalsClose } from '../../core/edge-effects';
import { BoardLine, boardSizeOf, completedLines } from '../../core/game-rules';
import { goalOf, patternOf } from '../../core/patterns';
import { HapticsService } from '../../core/haptics.service';
import { PublicPartyState } from '../../core/models';
import { SoundService } from '../../core/sound.service';
import { ToastService } from '../../ui/toast.service';

/** How long a finished line sparkles. */
export const SPARK_MS = 900;

/** What the game room hands over: the signals it already keeps. */
export interface EdgeEffectsInputs {
  state: Signal<PublicPartyState | null>;
  meId: Signal<string | null>;
  /** My turn, I am still playing, and no call of mine is in flight. */
  myClock: Signal<boolean>;
  /** Seconds left on the running turn (fractional), or null. */
  secondsLeft: Signal<number | null>;
}

/**
 * The "edge of your seat" effects of the in-game screen, kept out of the
 * game room so it only binds the results:
 *
 * - one away: one more call gives you BINGO (from your own board only): the
 *   board's heartbeat, the glow on the winning cells, one soft buzz;
 * - rival close: another player's public line count reaches 4: a toast
 *   once per player per game (taken away when the game ends), and their
 *   row in the strip is marked;
 * - the warm clock in the last seconds of your turn, with soft ticks and a
 *   buzz at 3 s;
 * - a quick sparkle on each line you finish.
 *
 * The Effects setting decides how much of this happens (see
 * EffectsSettingsService); motion itself is done by CSS keyed on `level`.
 * Must be created in an injection context (a component field).
 */
export class EdgeEffects {
  private readonly settings = inject(EffectsSettingsService);
  private readonly sound = inject(SoundService);
  private readonly haptics = inject(HapticsService);
  private readonly toasts = inject(ToastService);
  private readonly browser = inject(BROWSER_WINDOW);

  /** Full, reduced or off: the board and banner style their effects on it. */
  readonly level = this.settings.level;

  /** One more call would give me BINGO (null while not playing, or when it would not). */
  readonly oneAway: Signal<OneAway | null>;
  /** The glowing cells: every line one call from finishing my fifth. */
  readonly nearCells: Signal<ReadonlySet<number>>;
  /** The cells of the numbers that would do it. */
  readonly keyCells: Signal<ReadonlySet<number>>;
  /** Other players on 4 lines, by their public count. */
  readonly hotIds: Signal<string[]>;
  /** My turn's last seconds: the clock is warm. */
  readonly clockWarm: Signal<boolean>;
  /** Cells of lines I just finished, while they sparkle. */
  readonly sparkCells = signal<ReadonlySet<number>>(new Set());

  private readonly rivals = new RivalWatch();
  private lastLines: { key: string; lines: BoardLine[] } | null = null;
  private lastOneAway: { key: string; on: boolean } | null = null;
  private lastTick: { turn: string; second: number } | null = null;
  private sparkTimer: ReturnType<typeof setTimeout> | null = null;
  /** The rival toasts of the game in progress, taken away when it ends. */
  private rivalToasts: number[] = [];

  constructor(private readonly inputs: EdgeEffectsInputs) {
    const playing = computed(() => {
      const s = inputs.state();
      const me = s?.players.find((p) => p.userId === inputs.meId());
      return s?.status === 'in_progress' && !!me && !me.quit ? s : null;
    });
    this.oneAway = computed(() => {
      const s = playing();
      if (!s) return null;
      const pattern = patternOf(s.settings);
      return oneAway(s.yourLayout, s.calledNumbers, goalOf(boardSizeOf(s.settings), pattern), pattern);
    });
    this.nearCells = computed(() => new Set(this.oneAway()?.cells ?? []));
    this.keyCells = computed(() => new Set(this.oneAway()?.keys ?? []));
    this.hotIds = computed(() => {
      const s = inputs.state();
      if (!this.settings.on() || s?.status !== 'in_progress') return [];
      return rivalsClose(s.players, inputs.meId(), goalOf(boardSizeOf(s.settings), patternOf(s.settings))).map((p) => p.userId);
    });
    const seconds = computed(() => {
      const left = inputs.secondsLeft();
      return left === null ? null : Math.ceil(left);
    });
    this.clockWarm = computed(() => {
      const s = seconds();
      return this.settings.on() && inputs.myClock() && s !== null && s > 0 && s <= WARM_SECONDS;
    });

    effect(() => {
      const s = inputs.state();
      untracked(() => this.onState(s));
    });
    effect(() => {
      const warm = this.clockWarm();
      const s = seconds();
      untracked(() => this.onClock(warm, s));
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.sparkTimer) clearTimeout(this.sparkTimer);
      this.clearRivalToasts();
    });
  }

  private onState(s: PublicPartyState | null): void {
    const meId = this.inputs.meId();
    const me = s?.players.find((p) => p.userId === meId);
    const gameKey = s && s.status === 'in_progress' ? s.roomCode : null;

    // "X has 4 lines!" is news only while the game runs: gone the moment it ends, and none on the results.
    if (!gameKey) this.clearRivalToasts();
    const pattern = patternOf(s?.settings);
    const toWin = goalOf(boardSizeOf(s?.settings), pattern);
    for (const rival of this.rivals.update(gameKey, s?.players ?? [], meId, toWin)) {
      if (!this.settings.on()) continue;
      const toast =
        pattern === 'classic'
          ? this.toasts.warn(`${rival.displayName} has ${toWin - 1} lines!`, { icon: 'bolt', detail: 'One more line and they win.' })
          : this.toasts.warn(`${rival.displayName} needs one more cell!`, { icon: 'bolt', detail: 'One more pattern cell and they win.' });
      this.rivalToasts.push(toast);
    }

    const playingKey = gameKey && me && !me.quit ? gameKey : null;
    // Lines I just finished sparkle (not on the first state seen: a reload is not news).
    // A pattern game's lines don't count: nothing sparkles for them.
    const lines = playingKey && s && pattern === 'classic' ? completedLines(s.yourLayout, s.calledNumbers) : [];
    const prevLines = this.lastLines;
    this.lastLines = playingKey ? { key: playingKey, lines } : null;
    if (playingKey && prevLines?.key === playingKey) {
      const fresh = newLines(prevLines.lines, lines);
      if (fresh.length && this.settings.motion()) this.spark(fresh);
    }

    // One soft buzz when I first become one away.
    const on = this.oneAway() !== null;
    const prevOne = this.lastOneAway;
    this.lastOneAway = playingKey ? { key: playingKey, on } : null;
    if (playingKey && prevOne?.key === playingKey && on && !prevOne.on && this.settings.on()) {
      this.haptics.oneAway();
    }
  }

  private clearRivalToasts(): void {
    for (const id of this.rivalToasts) this.toasts.dismiss(id);
    this.rivalToasts = [];
  }

  private spark(lines: BoardLine[]): void {
    this.sparkCells.set(new Set(lines.flatMap((l) => l.cells)));
    if (this.sparkTimer) clearTimeout(this.sparkTimer);
    this.sparkTimer = setTimeout(() => {
      this.sparkTimer = null;
      this.sparkCells.set(new Set());
    }, SPARK_MS);
  }

  /** One soft tick per second in the warm seconds; a buzz at 3. Only while the tab is on screen. */
  private onClock(warm: boolean, second: number | null): void {
    if (!warm || second === null) return;
    const s = this.inputs.state();
    const turn = `${s?.roomCode}:${s?.currentTurnUserId}:${s?.calls.length}`;
    if (this.lastTick?.turn === turn && this.lastTick.second === second) return;
    this.lastTick = { turn, second };
    if (!this.visible()) return;
    this.sound.tick();
    if (second === HAPTIC_TICK_SECOND) this.haptics.tick();
  }

  private visible(): boolean {
    try {
      return this.browser.document.visibilityState !== 'hidden';
    } catch {
      return true;
    }
  }
}
