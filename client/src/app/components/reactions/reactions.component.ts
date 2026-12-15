import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, effect, inject, input, signal } from '@angular/core';
import type { Socket } from 'socket.io-client';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { REACTIONS, ReactionId, ReactionThrottle, reactionGlyph, toReaction } from '../../core/reactions';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { I18nService } from '../../i18n/i18n.service';
import { MessageKey } from '../../i18n/messages';
import { TPipe } from '../../i18n/t.pipe';

/** How long a reaction floats before it is gone; matches the CSS animation. */
const REACTION_KEYS: Record<ReactionId, MessageKey> = {
  clap: 'rx.clap',
  laugh: 'rx.laugh',
  wow: 'rx.wow',
  fire: 'rx.fire',
  party: 'rx.party',
  cry: 'rx.cry',
};

export const REACTION_SHOW_MS = 2_000;
/** Most reactions on screen at once: a new one past this drops the oldest. */
export const MAX_FLOATING = 6;

export interface FloatingReaction {
  id: number;
  glyph: string;
  name: string;
  mine: boolean;
  /** Horizontal spot, in % of the overlay width. */
  x: string;
}

/**
 * The reaction button plus the reactions floating up over the room. The
 * button sits in the room's top bar on every screen (it never takes a row of
 * its own); it opens a small tray (CDK Menu: arrow keys, Esc, focus return),
 * and picking an emoji sends it and closes the tray. Any person seated in the
 * room (not quit, not kicked) gets the button; the server checks the same and
 * drops what it can't send. Floats are decoration for sighted users only
 * (aria-hidden, no live region) so screen readers aren't spammed.
 */
@Component({
  selector: 'app-reactions',
  imports: [TPipe, CdkMenuTrigger, CdkMenu, CdkMenuItem],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'rx' },
  template: `
    <div class="rx-floats" aria-hidden="true">
      @for (f of floating(); track f.id) {
        <span class="rx-float" [class.rx-float--mine]="f.mine" [style.--x]="f.x">
          <span class="rx-float__e">{{ f.glyph }}</span><span class="rx-float__n">{{ f.name }}</span>
        </span>
      }
    </div>
    @if (canReact()) {
      <button type="button" class="icon-btn rx-open js-react" [attr.aria-label]="'rx.send' | t" [disabled]="!socket.connected()"
              [cdkMenuTriggerFor]="tray" [cdkMenuPosition]="positions" (cdkMenuClosed)="closeGuard.markClosed()">
        <span class="rx-open__e" aria-hidden="true">😀</span>
      </button>
      <ng-template #tray>
        <div class="menu rx-tray" cdkMenu [attr.aria-label]="'rx.send' | t">
          @for (r of reactions; track r.id) {
            <button type="button" class="rx-btn" cdkMenuItem [attr.data-reaction]="r.id" [attr.aria-label]="'rx.with' | t: { label: labelOf(r.id) }"
                    [disabled]="!socket.connected()" [cdkMenuItemDisabled]="!socket.connected()"
                    (cdkMenuItemTriggered)="send(r.id)">{{ r.glyph }}</button>
          }
        </div>
      </ng-template>
    }
  `,
  styles: `
    .rx{display:contents}
    .rx-floats{position:fixed;left:0;right:0;bottom:calc(72px + env(safe-area-inset-bottom));height:min(60%,420px);z-index:30;pointer-events:none;overflow:hidden}
    .rx-float{position:absolute;bottom:0;left:var(--x,50%);display:flex;flex-direction:column;align-items:center;gap:2px;translate:-50% 0;animation:rx-up 2s var(--ease-out) forwards}
    .rx-float__e{font-size:34px;line-height:1;filter:drop-shadow(0 2px 0 var(--edge))}
    .rx-float__n{max-width:9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 8px;border-radius:var(--r-pill);background:var(--inverse);color:var(--on-inverse);font-size:var(--fs-xs);font-weight:700}
    .rx-float--mine .rx-float__n{background:var(--mus);color:var(--on-mus)}
    .rx-open__e{font-size:22px;line-height:1}
    .rx-open:disabled{opacity:.45;cursor:default}
    .rx-tray{width:auto;display:grid;grid-template-columns:repeat(3,52px);gap:4px}
    .rx-btn{width:52px;height:52px;display:grid;place-items:center;padding:0;border:0;border-radius:var(--r-md);background:transparent;font-size:28px;line-height:1;transition:transform var(--dur-1) var(--ease-out),background var(--dur-1)}
    .rx-btn:hover:not(:disabled){background:var(--inset)}
    .rx-btn:disabled{opacity:.45;cursor:default}
    .rx-btn:active:not(:disabled){transform:scale(.88)}
    .rx-btn:focus-visible{outline:3px solid var(--focus);outline-offset:-3px}
    @keyframes rx-up{0%{opacity:0;transform:translateY(12px) scale(.7)}12%{opacity:1;transform:translateY(0) scale(1)}70%{opacity:1}100%{opacity:0;transform:translateY(-240px)}}
    @keyframes rx-fade{0%,100%{opacity:0}15%,70%{opacity:1}}
    @media (prefers-reduced-motion:reduce){.rx-float{animation-name:rx-fade;animation-timing-function:linear}.rx-btn{transition:none}.rx-btn:active{transform:none}}
  `,
})
export class ReactionsComponent {
  readonly roomCode = input.required<string>();

  protected readonly socket = inject(SocketService);
  private readonly auth = inject(AuthService);
  private readonly throttle = new ReactionThrottle();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private seq = 0;

  /** A tap that picks an emoji can come back as a click on the board under the tray. */
  protected readonly closeGuard = inject(OverlayCloseGuard);
  private readonly i18n = inject(I18nService);

  readonly reactions = REACTIONS;
  /** Below the button, right edges aligned; flips above when there's no room. */
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ];
  readonly floating = signal<FloatingReaction[]>([]);

  /** A person seated in this room who hasn't quit or been kicked (the server checks the same). */
  readonly canReact = computed(() => {
    const me = this.socket.state()?.players.find((p) => p.userId === this.auth.user?.userId);
    return !!me && !me.quit && !me.bot;
  });

  constructor() {
    // The reaction events live here, not in SocketService, to keep the
    // initial bundle small. Follow the socket when it is replaced (re-auth):
    // `connected` changes each time, which re-runs this effect.
    const onReaction = (raw: unknown) => this.receive(raw);
    let attached: Socket | null = null;
    effect(() => {
      this.socket.connected();
      const live = this.socket.raw();
      if (live === attached) return;
      attached?.off('party:reaction', onReaction);
      live?.on('party:reaction', onReaction);
      attached = live;
    });
    inject(DestroyRef).onDestroy(() => {
      attached?.off('party:reaction', onReaction);
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
    });
  }

  protected labelOf(id: ReactionId): string {
    return this.i18n.t(REACTION_KEYS[id]);
  }

  send(emoji: ReactionId): void {
    if (!this.canReact() || !this.throttle.tryTake()) return;
    // Fire and forget, and only while connected, so a tap isn't buffered and
    // sent late after a reconnect.
    const live = this.socket.raw();
    if (!live?.connected) return;
    // Our own shows once the server accepts it (its ack), so a tap the server
    // drops never looks sent: after a reload this throttle starts full while
    // the server's bucket may not be. The broadcast echo is skipped in `receive`.
    live.emit('party:react', { roomCode: this.roomCode(), emoji }, (ack?: { ok?: boolean }) => {
      if (ack?.ok) this.show(reactionGlyph(emoji), this.i18n.t('common.you'), true);
    });
  }

  private receive(raw: unknown): void {
    const r = toReaction(raw);
    if (!r || r.roomCode !== this.roomCode().toUpperCase()) return;
    if (r.userId === this.auth.user?.userId) return;
    this.show(reactionGlyph(r.emoji), r.displayName, false);
  }

  private show(glyph: string, name: string, mine: boolean): void {
    const id = ++this.seq;
    // Spread across 15%..85% so back-to-back ones don't stack on each other.
    const x = `${15 + ((id * 37) % 71)}%`;
    this.floating.update((list) => [...list, { id, glyph, name, mine, x }].slice(-MAX_FLOATING));
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.floating.update((list) => list.filter((f) => f.id !== id));
    }, REACTION_SHOW_MS);
    this.timers.add(timer);
  }
}
