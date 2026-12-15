import { CdkMenu, CdkMenuItemCheckbox, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { YourSwap } from '../../core/models';
import { SocketService } from '../../core/socket.service';
import { IconComponent } from '../../ui/icon.component';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { ToastService } from '../../ui/toast.service';
import { GodModeBridge } from './god-mode.bridge';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

/** How long to wait for the server to answer a toggle or a swap. */
export const GOD_MODE_ACK_MS = 5_000;
const FAILED = 'That did not work. Try again.';
const OFFLINE = "You're offline.";

let logIds = 0;

interface Ack {
  ok?: boolean;
  error?: string;
}

/**
 * The in-game options menu ("⋯" by your board). The room renders it only for
 * a player the server says holds God mode (`yourGodMode`, sent to them alone).
 * It switches the power on or off for this game; while on, two taps on your
 * own board swap those two numbers. A second switch, Suggestions, has the
 * server tell this player what to call (`yourSuggestion`); the room marks it
 * on the board and the menu names it ("Try 14 · 63%", the chance only when the
 * server knows it well, and by how much it beats the next best call), or,
 * with God mode on, marks two of your cells to swap ("Swap the marked pair ·
 * 3 left"), on or off your turn; the room leads with that one action above the
 * board, with a one-tap Swap button (`GodModeBridge.swapPair`). Once you swapped, the menu also lists your swaps
 * this game, newest first (`yourSwapLog`, sent to you alone). A swap never
 * wins by itself: a board it completes wins on the next call. It lives in the lazy game-room chunk and
 * its events go out through `SocketService.raw()`, so it adds nothing to the
 * initial bundle.
 */
@Component({
  selector: 'app-god-mode',
  imports: [TPipe, CdkMenuTrigger, CdkMenu, CdkMenuItemCheckbox, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'gm' },
  template: `
    <button type="button" class="icon-btn icon-btn--plain gm-btn js-game-options" [attr.aria-label]="'gm.options' | t"
            [cdkMenuTriggerFor]="menu" [cdkMenuPosition]="positions" (cdkMenuClosed)="closeGuard.markClosed()">
      <svg icon="more"></svg>
    </button>
    <ng-template #menu>
      <div class="menu" cdkMenu [attr.aria-label]="'gm.options' | t">
        <button type="button" class="menu__item js-god-mode" cdkMenuItemCheckbox [cdkMenuItemChecked]="on()"
                [cdkMenuItemDisabled]="busy()" (cdkMenuItemTriggered)="toggle()">
          <svg icon="bolt"></svg>
          <span class="switch"><span>{{ 'gm.god' | t }}</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="on()" /></span>
        </button>
        <button type="button" class="menu__item js-god-suggest" cdkMenuItemCheckbox [cdkMenuItemChecked]="suggest()"
                [cdkMenuItemDisabled]="busy()" (cdkMenuItemTriggered)="toggleSuggest()">
          <svg icon="eye"></svg>
          <span class="switch"><span>{{ 'gm.suggest' | t }}@if (suggest() && tipText(); as text) {<small class="gm-tip">{{ text }}</small>}</span>
            <input type="checkbox" role="presentation" tabindex="-1" aria-hidden="true" [checked]="suggest()" /></span>
        </button>
        @if (swapLines().length) {
          <div class="gm-log js-swap-log" role="group" [attr.aria-labelledby]="logId">
            <p class="gm-log__h" [id]="logId">{{ 'gm.swaps' | t }}</p>
            <ol class="gm-log__list" role="list">
              @for (line of swapLines(); track $index) {<li>{{ line }}</li>}
            </ol>
          </div>
        }
      </div>
    </ng-template>
  `,
  styles: `
    .gm{display:inline-flex;align-self:center}
    .gm-btn{width:32px;height:32px;margin:0 -4px 0 0;border-radius:10px}
    .board .cell.is-swap{cursor:pointer}
    .board .cell.is-swap-pick{z-index:1;transform:translateY(-3px);box-shadow:0 0 0 4px var(--mus),var(--lift-2)}
    @media (prefers-reduced-motion:reduce){.board .cell.is-swap-pick{transform:none}}
    .gm-tip{display:block;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2)}
    .gm-log{margin-top:4px;padding:8px 12px 4px;border-top:1px solid var(--line)}
    .gm-log__h{margin:0 0 4px;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
    .gm-log__list{margin:0;padding:0;list-style:none;max-height:9.5em;overflow-y:auto;font-size:var(--fs-sm);font-variant-numeric:tabular-nums}
    .gm-log__list li{padding:2px 0}
    .board .cell.is-tip{background:color-mix(in srgb,var(--mus) 16%,var(--paper))}
    .board .cell.is-swap-tip{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--mus) 70%,transparent)}
    .board .cell.is-avoid::before{content:"";position:absolute;top:9%;right:9%;width:5px;height:5px;border-radius:50%;background:var(--ink-2);opacity:.4}
  `,
})
export class GodModeComponent {
  readonly roomCode = input.required<string>();
  /** Switched on for this game, as the server last said. */
  readonly on = input.required<boolean>();
  /** Suggestions switched on for this game, as the server last said. */
  readonly suggest = input(false);
  /** The number the server suggests calling, while suggestions are on. */
  readonly tip = input<number | null>(null);
  /** The holder's chance to win after the tip, 0-100, when the server knows it well. */
  readonly winPercent = input<number | null>(null);
  /** The server suggests a swap first (its two cells are marked on the board). */
  readonly swapTip = input(false);
  /** Swaps left in the suggested plan, this one included. */
  readonly swapLeft = input(0);
  /** How many points the tip beats the next best call by, when the server knows it. */
  readonly gainPercent = input<number | null>(null);
  /** Your swaps this game, oldest first, as the server last said. */
  readonly swapLog = input<readonly YourSwap[]>([]);
  /** The numbers called so far, in order: names the call each swap came after. */
  readonly calledNumbers = input<readonly number[]>([]);

  /** The swap log as the menu shows it, newest first: "14 ⇄ 22, after call 7 (31)". */
  readonly swapLines = computed(() => {
    const called = this.calledNumbers();
    return this.swapLog()
      .map(({ numbers: [x, y], afterCalls }) => {
        const last = called[afterCalls - 1];
        const when = afterCalls === 0
          ? this.i18n.t('gm.beforeFirst')
          : last !== undefined ? this.i18n.t('gm.afterCallN', { n: afterCalls, num: last }) : this.i18n.t('gm.afterCall', { n: afterCalls });
        return `${x} ⇄ ${y}, ${when}`;
      })
      .reverse();
  });

  /** What the menu says under Suggestions, or null for nothing. */
  readonly tipText = computed(() => {
    if (this.swapTip()) return this.swapLeft() > 1 ? this.i18n.t('gm.swapPairLeft', { n: this.swapLeft() }) : this.i18n.t('gm.swapPair');
    const tip = this.tip();
    if (tip === null) return null;
    const pct = this.winPercent();
    const gain = this.gainPercent();
    if (pct === null) return this.i18n.t('gm.try', { n: tip });
    return gain ? this.i18n.t('gm.tryPctGain', { n: tip, pct, gain }) : this.i18n.t('gm.tryPct', { n: tip, pct });
  });

  private readonly i18n = inject(I18nService);
  private readonly socket = inject(SocketService);
  private readonly bridge = inject(GodModeBridge);
  private readonly toasts = inject(ToastService);
  protected readonly closeGuard = inject(OverlayCloseGuard);

  readonly busy = signal(false);
  private swapping = false;
  protected readonly logId = `gm-log-${++logIds}`;

  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ];

  constructor() {
    this.bridge.tap = (index) => void this.pick(index);
    this.bridge.swapPair = (a, b) => {
      this.bridge.picked.set(null);
      void this.swap(a, b);
    };
    // Switched off (here, by the server or by a new game): drop a half-made pick.
    effect(() => {
      if (!this.on()) untracked(() => this.bridge.picked.set(null));
    });
    inject(DestroyRef).onDestroy(() => {
      this.bridge.tap = null;
      this.bridge.swapPair = null;
      this.bridge.picked.set(null);
    });
  }

  async toggle(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const ack = await this.send('party:godMode', { roomCode: this.roomCode(), on: !this.on() });
    this.busy.set(false);
    if (!ack.ok) this.toasts.error(this.i18n.tr(ack.error ?? FAILED));
  }

  async toggleSuggest(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const ack = await this.send('party:godSuggest', { roomCode: this.roomCode(), on: !this.suggest() });
    this.busy.set(false);
    if (!ack.ok) this.toasts.error(this.i18n.tr(ack.error ?? FAILED));
  }

  /** A tap on your own board while it is on: the first picks, the second swaps. */
  async pick(index: number): Promise<void> {
    if (!this.on() || this.swapping) return;
    const first = this.bridge.picked();
    if (first === null) {
      this.bridge.picked.set(index);
      return;
    }
    this.bridge.picked.set(null);
    if (first === index) return;
    await this.swap(first, index);
  }

  /** Swaps two of your cells (two taps, or the suggested pair in one). */
  async swap(a: number, b: number): Promise<void> {
    if (!this.on() || this.swapping || a === b) return;
    this.swapping = true;
    const ack = await this.send('party:swap', { roomCode: this.roomCode(), a, b });
    this.swapping = false;
    if (!ack.ok) this.toasts.error(this.i18n.tr(ack.error ?? FAILED));
  }

  /** Sends on the live socket, never buffered for a later reconnect; resolves with the server's ack. */
  private send(event: string, payload: object): Promise<Ack> {
    const live = this.socket.raw();
    if (!live?.connected) return Promise.resolve({ ok: false, error: OFFLINE });
    return new Promise((resolve) => {
      live.timeout(GOD_MODE_ACK_MS).emit(event, payload, (err: unknown, ack?: Ack) => resolve(err || !ack ? { ok: false } : ack));
    });
  }
}
