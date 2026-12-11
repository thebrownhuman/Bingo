import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import {
  BOT_SPEEDS,
  BotSpeed,
  DEFAULT_ROOM_SETTINGS,
  RoomSettings,
  TURN_SECONDS_OPTIONS,
  TurnSeconds,
} from '../../core/models';
import { SocketService } from '../../core/socket.service';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';

const BOT_SPEED_LABELS: Record<BotSpeed, string> = { relaxed: 'Relaxed', normal: 'Normal', fast: 'Fast' };

export function botSpeedLabel(speed: BotSpeed): string {
  return BOT_SPEED_LABELS[speed] ?? speed;
}

/** The room's settings, or the defaults when an older server sends none. */
export function roomSettingsOf(state: { settings?: RoomSettings } | null | undefined): RoomSettings {
  return state?.settings ?? DEFAULT_ROOM_SETTINGS;
}

/** One line for the game screen: "30 s turns", plus the bot pace when bots play ("15 s turns · Fast bots"). */
export function roomSettingsSummary(settings: RoomSettings, withBots: boolean): string {
  const turns = `${settings.turnSeconds} s turns`;
  return withBots ? `${turns} · ${botSpeedLabel(settings.botSpeed)} bots` : turns;
}

let nextId = 0;

/**
 * The "Room settings" card on the setup screen. The host picks the turn limit
 * and bot speed with segmented buttons; everyone else reads them. The server
 * pushes the new state to everyone, so nothing changes here until it does.
 */
@Component({
  selector: 'app-room-settings',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card card--flat rs" [attr.aria-labelledby]="id + '-h'">
      <div class="card__head">
        <h2 class="h3" [id]="id + '-h'">Room settings</h2>
        @if (!canEdit()) {<span class="sm muted rs__lock"><svg icon="lock" class="ic--sm" />Set by the host</span>}
      </div>
      @if (canEdit()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-turn'">Turn time</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-turn'">
            @for (t of turnOptions; track t) {
              <button type="button" class="js-turn" [attr.aria-pressed]="current().turnSeconds === t"
                      [attr.aria-label]="t + ' seconds'" [disabled]="pending()" (click)="pick({ turnSeconds: t })">{{ t }} s</button>
            }
          </div>
        </div>
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-bots'">Bot speed</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-bots'">
            @for (b of botSpeeds; track b) {
              <button type="button" class="js-bots" [attr.aria-pressed]="current().botSpeed === b"
                      [disabled]="pending()" (click)="pick({ botSpeed: b })">{{ label(b) }}</button>
            }
          </div>
        </div>
        <p class="sm muted">When time runs out, we call a number for that player.</p>
      } @else {
        <dl class="rs__list">
          <div><dt>Turn time</dt><dd class="js-turn-ro">{{ current().turnSeconds }} seconds</dd></div>
          <div><dt>Bot speed</dt><dd class="js-bots-ro">{{ label(current().botSpeed) }}</dd></div>
        </dl>
      }
    </section>
  `,
  styles: `
    .rs{gap:12px}
    .rs__lock{display:inline-flex;align-items:center;gap:4px}
    .rs__field{display:flex;flex-direction:column;gap:6px}
    .rs__label,.rs__list dt{font-weight:600;font-size:var(--fs-sm);color:var(--ink-2)}
    .seg button{height:36px;font-size:var(--fs-sm)}
    .seg button:disabled{opacity:.6}
    .rs__list{display:flex;flex-direction:column;gap:6px;margin:0}
    .rs__list div{display:flex;justify-content:space-between;gap:12px}
    .rs__list dd{margin:0;font-weight:700}
    @container app (min-width:880px){:host(.rs--mobile){display:none}}
  `,
})
export class RoomSettingsComponent {
  private readonly socket = inject(SocketService);
  private readonly toasts = inject(ToastService);

  readonly roomCode = input.required<string>();
  /** Missing from older servers: shows the defaults. */
  readonly settings = input<RoomSettings | undefined>(undefined);
  /** The host in setup. Everyone else gets read-only text. */
  readonly canEdit = input(false);

  protected readonly id = `rs-${nextId++}`;
  protected readonly turnOptions = TURN_SECONDS_OPTIONS;
  protected readonly botSpeeds = BOT_SPEEDS;
  protected readonly label = botSpeedLabel;
  protected readonly current = computed(() => this.settings() ?? DEFAULT_ROOM_SETTINGS);
  protected readonly pending = signal(false);

  async pick(patch: { turnSeconds?: TurnSeconds; botSpeed?: BotSpeed }): Promise<void> {
    const now = this.current();
    const unchanged = (patch.turnSeconds ?? now.turnSeconds) === now.turnSeconds && (patch.botSpeed ?? now.botSpeed) === now.botSpeed;
    if (unchanged || this.pending()) return;
    this.pending.set(true);
    try {
      // Host only, in setup. The server pushes the new state to everyone.
      const ack = await this.socket.emitWithAck('party:settings', { roomCode: this.roomCode(), ...patch });
      if (!ack.ok) this.toasts.error(ack.error ?? 'Could not change the room settings.');
    } finally {
      this.pending.set(false);
    }
  }
}
