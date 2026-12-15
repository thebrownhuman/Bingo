import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { SocketService } from '../../core/socket.service';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { Lang } from '../../i18n/types';
import { translate, translatePlural } from '../../i18n/translate';

/** Socket event the host sends; the server answers `{ ok, invited }` or `{ ok: false, error, retryAfterMs? }`. */
export const INVITE_ONLINE_EVENT = 'party:inviteOnline';

/** "Invited 3 players" / "No one else is online right now". */
export function invitedMessage(invited: number, lang: Lang = 'en'): string {
  if (invited <= 0) return translate(lang, 'io.none');
  return translatePlural(lang, 'io.invited', invited);
}

/** 105 000 ms -> "1:45" (rounded up, so it never shows 0:00 while still waiting). */
export function formatWait(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * When each room may invite again (epoch ms), kept outside the component:
 * the setup screen swaps layouts when the host readies, which recreates it.
 */
const limitedUntil = new Map<string, number>();

/**
 * The host's "Invite everyone online" button on the setup screen. One press
 * asks every other signed-in player who is online (and not in a game) to
 * join; the server answers with how many it reached. While rate limited the
 * button is disabled with a "Try again in 1:45" countdown.
 */
@Component({
  selector: 'app-invite-online',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="io">
      <button type="button" class="btn btn--sm js-invite-online" [disabled]="busy() || waitMs() > 0" [attr.aria-describedby]="statusId"
              (click)="send()"><svg icon="bell" />{{ 'io.button' | t }}</button>
      <p class="sm muted io__status js-invite-status" [id]="statusId" role="status" aria-live="polite">
        {{ statusText() }}
      </p>
    </div>`,
  styles: `
    :host{display:block}
    .io{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-3)}
    .io__status{margin:0}
  `,
})
export class InviteOnlineComponent {
  readonly roomCode = input.required<string>();

  private readonly socket = inject(SocketService);
  private readonly i18n = inject(I18nService);
  private static nextId = 0;
  readonly statusId = `invite-online-status-${++InviteOnlineComponent.nextId}`;

  readonly busy = signal(false);
  readonly message = signal('');
  /** Bumped every second while waiting, so the countdown re-renders. */
  private readonly now = signal(Date.now());
  private readonly until = signal(0);
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly waitMs = computed(() => Math.max(0, this.until() - this.now()));
  readonly statusText = computed(() => (this.waitMs() > 0 ? this.i18n.t('io.tryAgain', { time: formatWait(this.waitMs()) }) : this.message()));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
    // Pick up a limit from before the component was recreated.
    queueMicrotask(() => {
      const until = limitedUntil.get(this.roomCode()) ?? 0;
      if (until > Date.now()) this.startWait(until);
    });
  }

  async send(): Promise<void> {
    if (this.busy() || this.waitMs() > 0) return;
    this.busy.set(true);
    const code = this.roomCode();
    const ack = await this.socket.emitWithAck(INVITE_ONLINE_EVENT, { roomCode: code });
    this.busy.set(false);
    const retry = ack['retryAfterMs'];
    if (typeof retry === 'number' && retry > 0) {
      this.message.set('');
      this.startWait(Date.now() + retry);
      return;
    }
    if (!ack.ok) {
      this.message.set(this.i18n.tr(ack.error ?? 'Could not send the invite.'));
      return;
    }
    const invited = typeof ack['invited'] === 'number' ? ack['invited'] : 0;
    this.message.set(invitedMessage(invited, this.i18n.lang()));
  }

  private startWait(until: number): void {
    limitedUntil.set(this.roomCode(), until);
    this.until.set(until);
    this.now.set(Date.now());
    this.stopTimer();
    this.timer = setInterval(() => {
      this.now.set(Date.now());
      if (this.waitMs() <= 0) this.stopTimer();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Specs only: forget remembered limits. */
export function resetInviteOnlineLimits(): void {
  limitedUntil.clear();
}
