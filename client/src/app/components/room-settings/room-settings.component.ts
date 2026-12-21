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
  WIN_PATTERNS,
  WinPattern,
} from '../../core/models';
import { goalOf, patternCells, patternNameKey, patternOf } from '../../core/patterns';
import { GameTransport } from '../../core/game-transport';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { MessageKey } from '../../i18n/messages';
import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { canChangeSeries, seriesSettingLabel, seriesSettingOf } from '../series/series.component';
import { ToastService } from '../../ui/toast.service';
import { boardSizeOf, botSpeedOf, isSpeed, turnSecondsOf } from '../../core/game-rules';
import { TPipe } from '../../i18n/t.pipe';

const BOT_SPEED_KEYS: Record<BotSpeed, MessageKey> = { relaxed: 'rs.relaxed', normal: 'rs.normalSpeed', fast: 'rs.fast' };

export function botSpeedLabel(speed: BotSpeed, lang: Lang = 'en'): string {
  const key = BOT_SPEED_KEYS[speed];
  return key ? translate(lang, key) : speed;
}

const HINTS_KEYS: Record<HintsSetting, MessageKey> = { off: 'common.off', three: 'rs.hints3', unlimited: 'rs.unlimited' };

export function hintsLabel(setting: HintsSetting | undefined, lang: Lang = 'en'): string {
  return translate(lang, HINTS_KEYS[setting ?? 'off'] ?? 'common.off');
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
export function boardSizeDetail(size: BoardSize, lang: Lang = 'en'): string {
  return translate(lang, 'rs.boardDetail', { max: size * size, n: size });
}

/**
 * One line for the game screen: "30 s turns", plus the bot pace when bots play ("15 s turns · Fast bots").
 * A 6x6 room leads with its board: "6×6 · 6 lines to win · 30 s turns". A Speed room: "Speed · 10 s turns · Fast bots".
 * A Blind room says so after Speed: "Speed · Blind · 10 s turns".
 * A pattern room names its shape before the turns: "Four corners to win · 30 s turns".
 */
export function roomSettingsSummary(settings: RoomSettings, withBots: boolean, lang: Lang = 'en'): string {
  const size = boardSizeOf(settings);
  const blind = settings.blind === true ? `${translate(lang, 'rs.blindWord')} · ` : '';
  const pattern = patternOf(settings);
  // A pattern game is won by its shape, not lines: the board then names its size alone.
  const board = size === 6 ? `${boardSizeLabel(size)} · ${pattern === 'classic' ? `${translate(lang, 'rs.linesToWin', { n: size })} · ` : ''}` : '';
  const speed = isSpeed(settings) ? `${translate(lang, 'rs.speedWord')} · ` : '';
  const shape = pattern === 'classic' ? '' : `${translate(lang, 'pat.toWin', { name: translate(lang, patternNameKey(pattern)) })} · `;
  const turns = `${speed}${blind}${board}${shape}${translate(lang, 'rs.turns', { n: turnSecondsOf(settings) })}`;
  return withBots ? `${turns} · ${translate(lang, 'rs.botsSuffix', { speed: botSpeedLabel(botSpeedOf(settings), lang) })}` : turns;
}

/** A pattern's mini board for the picker: which cells light up. Classic shows an example of lines (a row, a column, a diagonal). */
export function patternPreview(pattern: WinPattern, size: BoardSize): boolean[] {
  const on = new Set<number>(
    pattern === 'classic' ? Array.from({ length: size }, (_, i) => [i, i * size + 1, i * size + i]).flat() : patternCells(pattern, size),
  );
  return Array.from({ length: size * size }, (_, c) => on.has(c));
}

/** Under the pattern picker: what wins. */
export function patternNote(pattern: WinPattern, size: BoardSize, lang: Lang = 'en'): string {
  return pattern === 'classic' ? translate(lang, 'pat.noteClassic', { n: size }) : translate(lang, 'pat.note', { n: goalOf(size, pattern) });
}

const BLIND_OPTIONS = ['off', 'on'] as const;
/** What Blind mode does, under its buttons and on the read-only row. */
export const BLIND_NOTE = "Nobody sees anyone else's lines until the game ends. Teammates still see each other's.";

/** BLIND_NOTE in a given language. */
export function blindNoteIn(lang: Lang): string {
  return translate(lang, 'rs.blindNote');
}

let nextId = 0;

/**
 * The "Room settings" card on the setup screen. The host picks the board size, pattern, turn limit,
 * bot speed, hints, series, teams and Blind mode with segmented buttons; everyone else reads them. The server
 * pushes the new state to everyone, so nothing changes here until it does.
 */
@Component({
  selector: 'app-room-settings',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card card--flat rs" [attr.aria-labelledby]="id + '-h'">
      <div class="card__head">
        <h2 class="h3" [id]="id + '-h'">{{ 'rs.title' | t }}</h2>
        @if (!canEdit()) {<span class="sm muted rs__lock"><svg icon="lock" class="ic--sm" />{{ 'rs.byHost' | t }}</span>}
      </div>
      @if (canEdit()) {
        @if (showBoard()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-board'">{{ 'rs.board' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-board'" [attr.aria-describedby]="id + '-board-note'">
            @for (b of boardSizes; track b) {
              <button type="button" class="js-board" [attr.data-board]="b" [attr.aria-pressed]="boardNow() === b"
                      [attr.aria-label]="'rs.byLabel' | t: { n: b }" [disabled]="pending()" (click)="pick({ boardSize: b })">{{ boardLabelOf(b) }}</button>
            }
          </div>
          <p class="sm muted js-board-note" [id]="id + '-board-note'">{{ boardDetailOf(boardNow()) }} {{ 'rs.clears' | t }}</p>
        </div>
        }
        @if (showPattern()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-pattern'">{{ 'pat.label' | t }}</span>
          <div class="rs__pats" role="group" [attr.aria-labelledby]="id + '-pattern'" [attr.aria-describedby]="id + '-pattern-note'">
            @for (o of patternOptions(); track o.pattern) {
              <button type="button" class="rs__pat js-pattern" [attr.data-pattern]="o.pattern" [attr.aria-pressed]="patternNow() === o.pattern"
                      [disabled]="pending()" (click)="pick({ pattern: o.pattern })">
                <span class="pp" [class.pp--6]="boardNow() === 6" aria-hidden="true">@for (on of o.cells; track $index) {<i [class.on]="on"></i>}</span>
                <span class="rs__pat-t">{{ o.key | t }}</span>
              </button>
            }
          </div>
          <p class="sm muted js-pattern-note" [id]="id + '-pattern-note'">{{ patternNoteNow() }}</p>
        </div>
        }
        @if (showSpeed()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-speed'">{{ 'rs.speed' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-speed'" [attr.aria-describedby]="id + '-speed-note'">
            @for (o of speedOptions; track o) {
              <button type="button" class="js-speed" [attr.data-speed]="o" [attr.aria-pressed]="speedNow() === o"
                      [disabled]="pending()" (click)="pick({ speed: o === 'on' })">{{ (o === 'on' ? 'common.on' : 'common.off') | t }}</button>
            }
          </div>
          <p class="sm muted js-speed-note" [id]="id + '-speed-note'">{{ 'rs.speedNote' | t }}</p>
        </div>
        }
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-turn'">{{ 'rs.turnTime' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-turn'" [attr.aria-describedby]="speedOn() ? id + '-speed-lock' : null">
            @for (t of turnOptions; track t) {
              <button type="button" class="js-turn" [attr.aria-pressed]="!speedOn() && current().turnSeconds === t"
                      [attr.aria-label]="'rs.seconds' | t: { n: t }" [disabled]="pending() || speedOn()" (click)="pick({ turnSeconds: t })">{{ 'rs.sShort' | t: { n: t } }}</button>
            }
          </div>
        </div>
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-bots'">{{ 'rs.botSpeed' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-bots'" [attr.aria-describedby]="speedOn() ? id + '-speed-lock' : null">
            @for (b of botSpeeds; track b) {
              <button type="button" class="js-bots" [attr.aria-pressed]="botNow() === b"
                      [disabled]="pending() || speedOn()" (click)="pick({ botSpeed: b })">{{ label(b) }}</button>
            }
          </div>
          @if (speedOn()) {
            <p class="sm muted js-speed-locked" [id]="id + '-speed-lock'">{{ 'rs.speedLocked' | t: { turns: current().turnSeconds, bots: label(current().botSpeed).toLowerCase() } }}</p>
          }
        </div>
        @if (showHints()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-hints'">{{ 'rs.hints' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-hints'">
            @for (h of hintsOptions; track h) {
              <button type="button" class="js-hints" [attr.data-hints]="h" [attr.aria-pressed]="hintsNow() === h"
                      [disabled]="pending()" (click)="pick({ hints: h })">{{ hintsLabelOf(h) }}</button>
            }
          </div>
        </div>
        }
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-series'">{{ 'rs.series' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-series'" [attr.aria-describedby]="seriesLocked() ? id + '-series-lock' : null">
            @for (o of seriesOptions; track o) {
              <button type="button" class="js-series" [attr.data-series]="o" [attr.aria-pressed]="seriesNow() === o"
                      [attr.aria-label]="seriesLabelOf(o)" [disabled]="pending() || seriesLocked()" (click)="pick({ series: o })">{{ seriesShort(o) }}</button>
            }
          </div>
          @if (seriesLocked()) {<p class="sm muted js-series-locked" [id]="id + '-series-lock'">{{ 'rs.seriesLocked' | t }}</p>}
        </div>
        @if (showTeams()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-teams'">{{ 'rs.teams' | t }}</span>
          <div class="rs__teams">
            <div class="seg" role="group" [attr.aria-labelledby]="id + '-teams'">
              @for (o of teamsOptions; track o) {
                <button type="button" class="js-teams" [attr.data-teams]="o" [attr.aria-pressed]="teamsNow() === o"
                        [disabled]="pending()" (click)="pick({ teams: o })">{{ (o === 'on' ? 'common.on' : 'common.off') | t }}</button>
              }
            </div>
            @if (teams()) {
              <button type="button" class="btn btn--sm js-shuffle-teams" [disabled]="pending()" (click)="shuffleTeams()"><svg icon="shuffle" />{{ 'rs.shuffle' | t }}</button>
            }
          </div>
          @if (teams()) {<p class="sm muted">{{ 'rs.teamsNote' | t }}</p>}
        </div>
        }
        @if (showBlind()) {
        <div class="rs__field">
          <span class="rs__label" [id]="id + '-blind'">{{ 'rs.blind' | t }}</span>
          <div class="seg" role="group" [attr.aria-labelledby]="id + '-blind'">
            @for (o of blindOptions; track o) {
              <button type="button" class="js-blind" [attr.data-blind]="o" [attr.aria-pressed]="blindNow() === o"
                      [disabled]="pending()" (click)="pick({ blind: o === 'on' })">{{ (o === 'on' ? 'common.on' : 'common.off') | t }}</button>
            }
          </div>
          @if (blindNow() === 'on') {<p class="sm muted js-blind-note">{{ blindNote() }}</p>}
        </div>
        }
        <p class="sm muted">{{ 'rs.timeout' | t }}</p>
      } @else {
        <dl class="rs__list">
          @if (showBoard()) {<div><dt>{{ 'rs.board' | t }}</dt><dd class="js-board-ro" [title]="boardDetailOf(boardNow())">{{ boardLabelOf(boardNow()) }}@if (patternNow() === 'classic') { · {{ 'rs.linesToWin' | t: { n: boardNow() } }}}</dd></div>}
          @if (showPattern()) {<div><dt>{{ 'pat.label' | t }}</dt><dd class="js-pattern-ro rs__pat-ro" [title]="patternNoteNow()"><span class="pp pp--sm" [class.pp--6]="boardNow() === 6" aria-hidden="true">@for (on of previewNow(); track $index) {<i [class.on]="on"></i>}</span>{{ patternKeyNow() | t }}</dd></div>}
          @if (showSpeed()) {<div><dt>{{ 'rs.speed' | t }}</dt><dd class="js-speed-ro">{{ (speedOn() ? 'common.on' : 'common.off') | t }}</dd></div>}
          <div><dt>{{ 'rs.turnTime' | t }}</dt><dd class="js-turn-ro">{{ 'rs.secondsN' | t: { n: turnNow() } }}</dd></div>
          <div><dt>{{ 'rs.botSpeed' | t }}</dt><dd class="js-bots-ro">{{ label(botNow()) }}</dd></div>
          @if (showHints()) {<div><dt>{{ 'rs.hints' | t }}</dt><dd class="js-hints-ro">{{ hintsLabelOf(hintsNow()) }}</dd></div>}
          <div><dt>{{ 'rs.series' | t }}</dt><dd class="js-series-ro">{{ seriesLabelOf(seriesNow()) }}</dd></div>
          @if (showTeams()) {<div><dt>{{ 'rs.teams' | t }}</dt><dd class="js-teams-ro">{{ teams() ? ('rs.redBlue' | t) : ('common.off' | t) }}</dd></div>}
          @if (showBlind()) {<div><dt>{{ 'rs.blind' | t }}</dt><dd class="js-blind-ro" [title]="blindNote()">{{ (blindNow() === 'on' ? 'common.on' : 'common.off') | t }}</dd></div>}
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
    .rs__pats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px;background:var(--inset);border:var(--bw-line) solid var(--line);border-radius:14px;padding:4px}
    .rs__pat{grid-column:span 2;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-height:68px;padding:6px 4px;border:var(--bw-line) solid transparent;border-radius:10px;background:none;color:var(--ink-2);font:inherit;font-weight:600;font-size:var(--fs-sm);cursor:pointer;min-width:0}
    .rs__pat:nth-child(n+4){grid-column:span 3}
    .rs__pat[aria-pressed="true"]{background:var(--paper);color:var(--ink);border-color:var(--edge);box-shadow:var(--lift-1)}
    .rs__pat:disabled{opacity:.6;cursor:default}
    .rs__pat-t{line-height:1.1;text-align:center;overflow-wrap:break-word;max-width:100%}
    .pp{display:grid;grid-template-columns:repeat(5,6px);grid-auto-rows:6px;gap:2px;flex:none}
    .pp--6{grid-template-columns:repeat(6,5px);grid-auto-rows:5px;gap:2px}
    .pp i{display:block;border-radius:1px;background:var(--line)}
    .pp i.on{background:var(--ink)}
    .pp--sm{grid-template-columns:repeat(5,4px);grid-auto-rows:4px;gap:1px;margin-inline-end:6px}
    .pp--sm.pp--6{grid-template-columns:repeat(6,3px);grid-auto-rows:3px}
    .rs__pat-ro{display:inline-flex;align-items:center}
    @container app (min-width:880px){:host(.rs--mobile){display:none}}
  `,
})
export class RoomSettingsComponent {
  private readonly socket = inject(GameTransport);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);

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
  /** False in a room that always plays Classic (a daily challenge): the Pattern row isn't shown at all. */
  readonly showPattern = input(true);

  protected readonly id = `rs-${nextId++}`;
  protected readonly turnOptions = TURN_SECONDS_OPTIONS;
  protected readonly botSpeeds = BOT_SPEEDS;
  protected label(b: BotSpeed): string {
    return botSpeedLabel(b, this.i18n.lang());
  }
  protected readonly current = computed(() => this.settings() ?? DEFAULT_ROOM_SETTINGS);
  protected readonly pending = signal(false);
  protected readonly seriesOptions = SERIES_SETTINGS;
  protected readonly hintsOptions = HINTS_SETTINGS;
  protected readonly hintsNow = computed<HintsSetting>(() => this.current().hints ?? 'off');
  protected hintsLabelOf(h: HintsSetting | undefined): string {
    return hintsLabel(h, this.i18n.lang());
  }
  protected readonly speedOptions = ['off', 'on'] as const;
  protected readonly speedOn = computed(() => isSpeed(this.current()));
  protected readonly speedNow = computed(() => (this.speedOn() ? 'on' : 'off'));
  /** The turn limit and bot speed in force (Speed's, or the host's own). */
  protected readonly turnNow = computed(() => turnSecondsOf(this.current()));
  protected readonly botNow = computed<BotSpeed>(() => botSpeedOf(this.current()));
  protected readonly boardSizes = BOARD_SIZES;
  protected readonly boardNow = computed<BoardSize>(() => boardSizeOf(this.current()));
  protected readonly boardLabelOf = boardSizeLabel;
  protected boardDetailOf(size: BoardSize): string {
    return boardSizeDetail(size, this.i18n.lang());
  }
  protected readonly seriesNow = computed(() => seriesSettingOf(this.series()));
  /** Mid-series: the server refuses a change until the series is won. */
  protected readonly seriesLocked = computed(() => !canChangeSeries(this.series()));
  protected seriesLabelOf(s: SeriesSetting): string {
    return seriesSettingLabel(s, this.i18n.lang());
  }
  protected readonly teamsOptions = TEAMS_SETTINGS;
  protected readonly teamsNow = computed<TeamsSetting>(() => (this.teams() ? 'on' : 'off'));
  protected readonly patternNow = computed<WinPattern>(() => patternOf(this.current()));
  protected readonly patternOptions = computed(() => {
    const size = this.boardNow();
    return WIN_PATTERNS.map((pattern) => ({ pattern, key: patternNameKey(pattern), cells: patternPreview(pattern, size) }));
  });
  protected readonly previewNow = computed(() => patternPreview(this.patternNow(), this.boardNow()));
  protected readonly patternKeyNow = computed(() => patternNameKey(this.patternNow()));
  protected readonly patternNoteNow = computed(() => patternNote(this.patternNow(), this.boardNow(), this.i18n.lang()));
  protected readonly blindOptions = BLIND_OPTIONS;
  protected readonly blindNow = computed<'on' | 'off'>(() => (this.current().blind === true ? 'on' : 'off'));
  protected readonly blindNote = computed(() => blindNoteIn(this.i18n.lang()));

  protected seriesShort(setting: SeriesSetting): string {
    return this.i18n.t(setting === 'off' ? 'common.off' : setting === 'bo3' ? 'ser.bo3Short' : 'ser.bo5Short');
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
    pattern?: WinPattern;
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
      (patch.blind ?? this.blindNow() === 'on') === (this.blindNow() === 'on') &&
      (patch.pattern ?? this.patternNow()) === this.patternNow();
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
      if (!ack.ok) this.toasts.error(this.i18n.tr(ack.error ?? 'Could not change the room settings.'));
    } finally {
      this.pending.set(false);
    }
  }
}
