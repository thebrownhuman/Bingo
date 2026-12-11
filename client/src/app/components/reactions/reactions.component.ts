import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, effect, inject, input, signal } from '@angular/core';
import type { Socket } from 'socket.io-client';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { REACTIONS, ReactionId, ReactionThrottle, isReactionId, reactionGlyph, toReaction } from '../../core/reactions';

/** How long a reaction floats before it is gone; matches the CSS animation. */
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
 * Reaction bar plus the reactions floating up over the room. Any person
 * seated in the room (not quit, not kicked) can tap one; the server checks
 * the same and drops what it can't send. Floats are decoration for sighted
 * users only (aria-hidden, no live region) so screen readers aren't spammed.
 */
@Component({
  selector: 'app-reactions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  // One delegated click listener on the host instead of `(click)` on each
  // button: a template listener here would compile to `ɵɵdomListener`, which
  // nothing else uses yet and which lands in the initial bundle's shared
  // Angular chunk (~0.1 kB over budget).
  host: { class: 'rx', '(click)': 'onTap($event)' },
  template: `
    <div class="rx-floats" aria-hidden="true">
      @for (f of floating(); track f.id) {
        <span class="rx-float" [class.rx-float--mine]="f.mine" [style.--x]="f.x">
          <span class="rx-float__e">{{ f.glyph }}</span><span class="rx-float__n">{{ f.name }}</span>
        </span>
      }
    </div>
    @if (canReact()) {
      <div class="rx-bar" role="group" aria-label="Send a reaction">
        @for (r of reactions; track r.id) {
          <button
            type="button"
            class="rx-btn"
            [attr.data-reaction]="r.id"
            [attr.aria-label]="'React with ' + r.label"
            [disabled]="!socket.connected()"
          >{{ r.glyph }}</button>
        }
      </div>
    }
  `,
  styles: `
    .rx-floats{position:absolute;left:0;right:0;bottom:calc(56px + env(safe-area-inset-bottom));height:min(60%,420px);z-index:30;pointer-events:none;overflow:hidden}
    .rx-float{position:absolute;bottom:0;left:var(--x,50%);display:flex;flex-direction:column;align-items:center;gap:2px;translate:-50% 0;animation:rx-up 2s var(--ease-out) forwards}
    .rx-float__e{font-size:34px;line-height:1;filter:drop-shadow(0 2px 0 var(--edge))}
    .rx-float__n{max-width:9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 8px;border-radius:var(--r-pill);background:var(--inverse);color:var(--on-inverse);font-size:var(--fs-xs);font-weight:700}
    .rx-float--mine .rx-float__n{background:var(--mus);color:var(--on-mus)}
    .rx-bar{flex:none;display:flex;justify-content:center;gap:var(--s-1);padding:4px max(var(--s-3),env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom)) max(var(--s-3),env(safe-area-inset-left));border-top:var(--bw-line) solid var(--line);background:var(--paper)}
    .rx-btn{flex:0 1 48px;min-width:40px;height:44px;border:0;border-radius:var(--r-md);background:transparent;font-size:24px;line-height:1;transition:transform var(--dur-1) var(--ease-out),background var(--dur-1)}
    .rx-btn:hover{background:var(--inset)}
    .rx-btn:active{transform:scale(.88)}
    .rx-btn:disabled{opacity:.45;cursor:default}
    .app:has(.rx-bar) .main{padding-bottom:var(--s-4)}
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

  readonly reactions = REACTIONS;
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

  onTap(event: Event): void {
    const id = (event.target as Element | null)?.closest('[data-reaction]')?.getAttribute('data-reaction');
    if (isReactionId(id)) this.send(id);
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
      if (ack?.ok) this.show(reactionGlyph(emoji), 'You', true);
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
