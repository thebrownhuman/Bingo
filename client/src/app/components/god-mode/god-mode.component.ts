import { CdkMenu, CdkMenuItemCheckbox, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, effect, inject, input, signal, untracked } from '@angular/core';
import { SocketService } from '../../core/socket.service';
import { IconComponent } from '../../ui/icon.component';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { ToastService } from '../../ui/toast.service';
import { GodModeBridge } from './god-mode.bridge';

/** How long to wait for the server to answer a toggle or a swap. */
export const GOD_MODE_ACK_MS = 5_000;
const FAILED = 'That did not work. Try again.';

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
 * on the board and the menu names it ("Try 14"). It lives in the lazy game-room chunk and
 * its events go out through `SocketService.raw()`, so it adds nothing to the
 * initial bundle.
 */
@Component({
  selector: 'app-god-mode',
  imports: [CdkMenuTrigger, CdkMenu, CdkMenuItemCheckbox, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'gm' },
  template: `
    <button type="button" class="icon-btn icon-btn--plain gm-btn js-game-options" aria-label="Game options"
            [cdkMenuTriggerFor]="menu" [cdkMenuPosition]="positions" (cdkMenuClosed)="closeGuard.markClosed()">
      <svg icon="more"></svg>
    </button>
    <ng-template #menu>
      <div class="menu" cdkMenu aria-label="Game options">
        <button type="button" class="menu__item js-god-mode" cdkMenuItemCheckbox [cdkMenuItemChecked]="on()"
                [cdkMenuItemDisabled]="busy()" (cdkMenuItemTriggered)="toggle()">
          <svg icon="bolt"></svg>
          <span class="switch"><span>God mode</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="on()" /></span>
        </button>
        <button type="button" class="menu__item js-god-suggest" cdkMenuItemCheckbox [cdkMenuItemChecked]="suggest()"
                [cdkMenuItemDisabled]="busy()" (cdkMenuItemTriggered)="toggleSuggest()">
          <svg icon="eye"></svg>
          <span class="switch"><span>Suggestions@if (suggest() && tip() !== null) {<small class="gm-tip">Try {{ tip() }}</small>}</span>
            <input type="checkbox" role="presentation" tabindex="-1" aria-hidden="true" [checked]="suggest()" /></span>
        </button>
      </div>
    </ng-template>
  `,
  styles: `
    .gm{display:inline-flex;align-self:center}
    .board-head:has(.gm){justify-content:flex-start;align-items:center;gap:var(--s-2)}
    .board-head:has(.gm)>span:first-child{margin-right:auto}
    .gm-btn{width:32px;height:32px;margin:-6px -4px -6px 0;border-radius:10px}
    .gm-hint{margin:0;padding:0 4px;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
    .board .cell.is-swap{cursor:pointer}
    .board .cell.is-swap-pick{z-index:1;transform:translateY(-3px);box-shadow:0 0 0 4px var(--mus),var(--lift-2)}
    @media (prefers-reduced-motion:reduce){.board .cell.is-swap-pick{transform:none}}
    .gm-tip{display:block;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2)}
    .board .cell.is-tip{background:color-mix(in srgb,var(--mus) 16%,var(--paper))}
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

  private readonly socket = inject(SocketService);
  private readonly bridge = inject(GodModeBridge);
  private readonly toasts = inject(ToastService);
  protected readonly closeGuard = inject(OverlayCloseGuard);

  readonly busy = signal(false);
  private swapping = false;

  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ];

  constructor() {
    this.bridge.tap = (index) => void this.pick(index);
    // Switched off (here, by the server or by a new game): drop a half-made pick.
    effect(() => {
      if (!this.on()) untracked(() => this.bridge.picked.set(null));
    });
    inject(DestroyRef).onDestroy(() => {
      this.bridge.tap = null;
      this.bridge.picked.set(null);
    });
  }

  async toggle(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const ack = await this.send('party:godMode', { roomCode: this.roomCode(), on: !this.on() });
    this.busy.set(false);
    if (!ack.ok) this.toasts.error(ack.error ?? FAILED);
  }

  async toggleSuggest(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const ack = await this.send('party:godSuggest', { roomCode: this.roomCode(), on: !this.suggest() });
    this.busy.set(false);
    if (!ack.ok) this.toasts.error(ack.error ?? FAILED);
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
    this.swapping = true;
    const ack = await this.send('party:swap', { roomCode: this.roomCode(), a: first, b: index });
    this.swapping = false;
    if (!ack.ok) this.toasts.error(ack.error ?? FAILED);
  }

  /** Sends on the live socket, never buffered for a later reconnect; resolves with the server's ack. */
  private send(event: string, payload: object): Promise<Ack> {
    const live = this.socket.raw();
    if (!live?.connected) return Promise.resolve({ ok: false, error: "You're offline." });
    return new Promise((resolve) => {
      live.timeout(GOD_MODE_ACK_MS).emit(event, payload, (err: unknown, ack?: Ack) => resolve(err || !ack ? { ok: false } : ack));
    });
  }
}
