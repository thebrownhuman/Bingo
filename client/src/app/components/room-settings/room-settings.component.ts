import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import {
  BOARD_SIZES,
  BOT_SPEEDS,
  BoardSize,
  BotSpeed,
  DEFAULT_ROOM_SETTINGS,
  HINTS_SETTINGS,
  HintsSetting,
  PublicSeries,
  RoomSettings,
  SERIES_SETTINGS,
  SeriesSetting,
  TEAMS_SETTINGS,
  TURN_SECONDS_OPTIONS,
  TeamsSetting,
  TurnSeconds,
} from '../../core/models';
import { GameTransport } from '../../core/game-transport';
import { IconComponent } from '../../ui/icon.component';
import { canChangeSeries, seriesSettingLabel, seriesSettingOf } from '../series/series.component';
import { ToastService } from '../../ui/toast.service';
import { boardSizeOf, botSpeedOf, isSpeed, turnSecondsOf } from '../../core/game-rules';

const BOT_SPEED_LABELS: Record<BotSpeed, string> = { relaxed: 'Relaxed', normal: 'Normal', fast: 'Fast' };

export function botSpeedLabel(speed: BotSpeed): string {
  return BOT_SPEED_LABELS[speed] ?? speed;
}

const HINTS_LABELS: Record<HintsSetting, string> = { off: 'Off', three: '3 per game', unlimited: 'Unlimited' };

export function hintsLabel(setting: HintsSetting | undefined): string {
  return HINTS_LABELS[setting ?? 'off'] ?? 'Off';
}

/** The room's settings, or the defaults when an older server sends none. */
export function roomSettingsOf(state: { settings?: RoomSettings } | null | undefined): RoomSettings {
  return state?.settings ?? DEFAULT_ROOM_SETTINGS;
}

/** "5×5" or "6×6". */
export function boardSizeLabel(size: BoardSize): string {
  return `${size}×${size}`;
}

/** "Numbers 1 to 36, 6 lines to win." (the setting's note). */
export function boardSizeDetail(size: BoardSize): string {
  return `Numbers 1 to ${size * size}, ${size} lines to win.`;
}

/**
 * One line for the game screen: "30 s turns", plus the bot pace when bots play ("15 s turns · Fast bots").
 * A 6x6 room leads with its board: "6×6 · 6 lines to win · 30 s turns". A Speed room: "Speed · 10 s turns · Fast bots".
 * A Blind room says so after Speed: "Speed · Blind · 10 s turns".
 */
export function roomSettingsSummary(settings: RoomSettings, withBots: boolean): string {
  const size = boardSizeOf(settings);
  const blind = settings.blind === true ? 'Blind · ' : '';
  const board = size === 6 ? `${boardSizeLabel(size)} · ${size} lines to win · ` : '';
  const speed = isSpeed(settings) ? 'Speed · ' : '';
  const turns = `${speed}${blind}${board}${turnSecondsOf(settings)} s turns`;
  return withBots ? `${turns} · ${botSpeedLabel(botSpeedOf(settings))} bots` : turns;
}

const BLIND_OPTIONS = ['off', 'on'] as const;
/** What Blind mode does, under its buttons and on the read-only row. */
export const BLIND_NOTE = "Nobody sees anyone else's lines until the game ends. Teammates still see each other's.";

let nextId = 0;

/**
 * The "Room settings" card on the setup screen. The host picks the board size, turn limit,
 * bot speed, hints, series, teams and Blind mode with segmented buttons; everyone else reads them. The server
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
        @if (showBoard()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-board'">Board</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-board'" [attr.aria-describedby]="id + '-board-note'">
            @for (b of boardSizes; track b) {
              <button type="button" class="js-board" [attr.data-board]="b" [attr.aria-pressed]="boardNow() === b"
                      [attr.aria-label]="b + ' by ' + b" [disabled]="pending()" (click)="pick({ boardSize: b })">{{ boardLabelOf(b) }}</button>
            }
          </div>
          <p class="sm muted js-board-note" [id]="id + '-board-note'">{{ boardDetailOf(boardNow()) }} Changing it clears every board.</p>
        </div>
        }
        @if (showSpeed()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-speed'">Speed</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-speed'" [attr.aria-describedby]="id + '-speed-note'">
            @for (o of speedOptions; track o) {
              <button type="button" class="js-speed" [attr.data-speed]="o" [attr.aria-pressed]="speedNow() === o"
                      [disabled]="pending()" (click)="pick({ speed: o === 'on' })">{{ o === 'on' ? 'On' : 'Off' }}</button>
            }
          </div>
          <p class="sm muted js-speed-note" [id]="id + '-speed-note'">10 seconds a turn, bots play fast.</p>
        </div>
        }
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-turn'">Turn time</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-turn'" [attr.aria-describedby]="speedOn() ? id + '-speed-lock' : null">
            @for (t of turnOptions; track t) {
              <button type="button" class="js-turn" [attr.aria-pressed]="!speedOn() && current().turnSeconds === t"
                      [attr.aria-label]="t + ' seconds'" [disabled]="pending() || speedOn()" (click)="pick({ turnSeconds: t })">{{ t }} s</button>
            }
          </div>
        </div>
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-bots'">Bot speed</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-bots'" [attr.aria-describedby]="speedOn() ? id + '-speed-lock' : null">
            @for (b of botSpeeds; track b) {
              <button type="button" class="js-bots" [attr.aria-pressed]="botNow() === b"
                      [disabled]="pending() || speedOn()" (click)="pick({ botSpeed: b })">{{ label(b) }}</button>
            }
          </div>
          @if (speedOn()) {
            <p class="sm muted js-speed-locked" [id]="id + '-speed-lock'">Locked by Speed: 10 s turns, fast bots. Your {{ current().turnSeconds }} s and {{ label(current().botSpeed).toLowerCase() }} bots come back when Speed is off.</p>
          }
        </div>
        @if (showHints()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-hints'">Hints</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-hints'">
            @for (h of hintsOptions; track h) {
              <button type="button" class="js-hints" [attr.data-hints]="h" [attr.aria-pressed]="hintsNow() === h"
                      [disabled]="pending()" (click)="pick({ hints: h })">{{ hintsLabelOf(h) }}</button>
            }
          </div>
        </div>
        }
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-series'">Series</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-series'" [attr.aria-describedby]="seriesLocked() ? id + '-series-lock' : null">
            @for (o of seriesOptions; track o) {
              <button type="button" class="js-series" [attr.data-series]="o" [attr.aria-pressed]="seriesNow() === o"
                      [attr.aria-label]="seriesLabelOf(o)" [disabled]="pending() || seriesLocked()" (click)="pick({ series: o })">{{ seriesShort(o) }}</button>
            }
          </div>
          @if (seriesLocked()) {<p class="sm muted js-series-locked" [id]="id + '-series-lock'">Locked until this series is won.</p>}
        </div>
        @if (showTeams()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-teams'">Teams</span>
          <div class="rs__teams">
            <div class="seg" role="group" [attr.aria-labelledby]="id + '-teams'">
              @for (o of teamsOptions; track o) {
                <button type="button" class="js-teams" [attr.data-teams]="o" [attr.aria-pressed]="teamsNow() === o"
                        [disabled]="pending()" (click)="pick({ teams: o })">{{ o === 'on' ? 'On' : 'Off' }}</button>
              }
            </div>
            @if (teams()) {
              <button type="button" class="btn btn--sm js-shuffle-teams" [disabled]="pending()" (click)="shuffleTeams()"><svg icon="shuffle" />Shuffle teams</button>
            }
          </div>
          @if (teams()) {<p class="sm muted">Red v Blue: the first teammate to finish wins for the team, and partners see each other's boards.</p>}
        </div>
        }
        @if (showBlind()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-blind'">Blind</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-blind'">
            @for (o of blindOptions; track o) {
              <button type="button" class="js-blind" [attr.data-blind]="o" [attr.aria-pressed]="blindNow() === o"
                      [disabled]="pending()" (click)="pick({ blind: o === 'on' })">{{ o === 'on' ? 'On' : 'Off' }}</button>
            }
          </div>
          @if (blindNow() === 'on') {<p class="sm muted js-blind-note">{{ blindNote }}</p>}
        </div>
        }
        <p class="sm muted">When time runs out, we call a number for that player.</p>
      } @else {
        <dl class="rs__list">
          @if (showBoard()) {<div><dt>Board</dt><dd class="js-board-ro" [title]="boardDetailOf(boardNow())">{{ boardLabelOf(boardNow()) }} · {{ boardNow() }} lines to win</dd></div>}
          @if (showSpeed()) {<div><dt>Speed</dt><dd class="js-speed-ro">{{ speedOn() ? 'On' : 'Off' }}</dd></div>}
          <div><dt>Turn time</dt><dd class="js-turn-ro">{{ turnNow() }} seconds</dd></div>
          <div><dt>Bot speed</dt><dd class="js-bots-ro">{{ label(botNow()) }}</dd></div>
          @if (showHints()) {<div><dt>Hints</dt><dd class="js-hints-ro">{{ hintsLabelOf(hintsNow()) }}</dd></div>}
          <div><dt>Series</dt><dd class="js-series-ro">{{ seriesLabelOf(seriesNow()) }}</dd></div>
          @if (showTeams()) {<div><dt>Teams</dt><dd class="js-teams-ro">{{ teams() ? 'Red v Blue' : 'Off' }}</dd></div>}
          @if (showBlind()) {<div><dt>Blind</dt><dd class="js-blind-ro" [title]="blindNote">{{ blindNow() === 'on' ? 'On' : 'Off' }}</dd></div>}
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
    .rs__teams{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
    .rs__teams .seg{flex:1 1 140px}
    .rs__teams .btn{flex:none}
    .rs__list{display:flex;flex-direction:column;gap:6px;margin:0}
    .rs__list div{display:flex;justify-content:space-between;gap:12px}
    .rs__list dd{margin:0;font-weight:700}
    @container app (min-width:880px){:host(.rs--mobile){display:none}}
  `,
})
export class RoomSettingsComponent {
  private readonly socket = inject(GameTransport);
  private readonly toasts = inject(ToastService);

  readonly roomCode = input.required<string>();
  /** Missing from older servers: shows the defaults. */
  readonly settings = input<RoomSettings | undefined>(undefined);
  /** The host in setup. Everyone else gets read-only text. */
  readonly canEdit = input(false);
  /** The room's series, or null / missing when off. */
  readonly series = input<PublicSeries | null | undefined>(null);
  /** False in a room that never has hints (a daily challenge): the Hints row isn't shown at all. */
  readonly showHints = input(true);
  /** False in a daily challenge, which is always 5x5. */
  readonly showBoard = input(true);
  /** False in a daily challenge, which never has Speed. */
  readonly showSpeed = input(true);
  /** Teams mode is on (`state.teams`). */
  readonly teams = input(false);
  /** False in a room that never has teams (a daily challenge): the Teams row isn't shown at all. */
  readonly showTeams = input(true);
  /** False in a room that never plays Blind (a daily challenge): the Blind row isn't shown at all. */
  readonly showBlind = input(true);

  protected readonly id = `rs-${nextId++}`;
  protected readonly turnOptions = TURN_SECONDS_OPTIONS;
  protected readonly botSpeeds = BOT_SPEEDS;
  protected readonly label = botSpeedLabel;
  protected readonly current = computed(() => this.settings() ?? DEFAULT_ROOM_SETTINGS);
  protected readonly pending = signal(false);
  protected readonly seriesOptions = SERIES_SETTINGS;
  protected readonly hintsOptions = HINTS_SETTINGS;
  protected readonly hintsNow = computed<HintsSetting>(() => this.current().hints ?? 'off');
  protected readonly hintsLabelOf = hintsLabel;
  protected readonly speedOptions = ['off', 'on'] as const;
  protected readonly speedOn = computed(() => isSpeed(this.current()));
  protected readonly speedNow = computed(() => (this.speedOn() ? 'on' : 'off'));
  /** The turn limit and bot speed in force (Speed's, or the host's own). */
  protected readonly turnNow = computed(() => turnSecondsOf(this.current()));
  protected readonly botNow = computed<BotSpeed>(() => botSpeedOf(this.current()));
  protected readonly boardSizes = BOARD_SIZES;
  protected readonly boardNow = computed<BoardSize>(() => boardSizeOf(this.current()));
  protected readonly boardLabelOf = boardSizeLabel;
  protected readonly boardDetailOf = boardSizeDetail;
  protected readonly seriesNow = computed(() => seriesSettingOf(this.series()));
  /** Mid-series: the server refuses a change until the series is won. */
  protected readonly seriesLocked = computed(() => !canChangeSeries(this.series()));
  protected readonly seriesLabelOf = seriesSettingLabel;
  protected readonly teamsOptions = TEAMS_SETTINGS;
  protected readonly teamsNow = computed<TeamsSetting>(() => (this.teams() ? 'on' : 'off'));
  protected readonly blindOptions = BLIND_OPTIONS;
  protected readonly blindNow = computed<'on' | 'off'>(() => (this.current().blind === true ? 'on' : 'off'));
  protected readonly blindNote = BLIND_NOTE;

  protected seriesShort(setting: SeriesSetting): string {
    return setting === 'off' ? 'Off' : setting === 'bo3' ? 'Bo3' : 'Bo5';
  }

  async pick(patch: {
    turnSeconds?: TurnSeconds;
    botSpeed?: BotSpeed;
    hints?: HintsSetting;
    series?: SeriesSetting;
    boardSize?: BoardSize;
    speed?: boolean;
    teams?: TeamsSetting;
    blind?: boolean;
  }): Promise<void> {
    const now = this.current();
    const unchanged =
      (patch.boardSize ?? this.boardNow()) === this.boardNow() &&
      (patch.speed ?? this.speedOn()) === this.speedOn() &&
      (patch.turnSeconds ?? now.turnSeconds) === now.turnSeconds &&
      (patch.botSpeed ?? now.botSpeed) === now.botSpeed &&
      (patch.hints ?? this.hintsNow()) === this.hintsNow() &&
      (patch.series ?? this.seriesNow()) === this.seriesNow() &&
      (patch.teams ?? this.teamsNow()) === this.teamsNow() &&
      (patch.blind ?? this.blindNow() === 'on') === (this.blindNow() === 'on');
    if (unchanged || this.pending()) return;
    await this.send(patch);
  }

  /** A new random split, sizes kept as even as they go. */
  shuffleTeams(): Promise<void> {
    if (this.pending()) return Promise.resolve();
    return this.send({ shuffleTeams: true });
  }

  private async send(patch: Record<string, unknown>): Promise<void> {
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
