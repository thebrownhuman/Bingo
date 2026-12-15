import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, Signal, computed, inject, input, output, ViewEncapsulation } from '@angular/core';
import { CallRecord, PublicPartyState, PublicPlayer } from '../../core/models';
import { BOARD_SIZE, boardSizeOf } from '../../core/game-rules';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { botTag } from '../shared/bots';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';

/** Numbers in a 5x5 game; a 6x6 room has 36 (the room passes its own total). */
const TOTAL = BOARD_SIZE * BOARD_SIZE;

/** "Lena", "Bot 1 (easy bot)", or "you" for your own id; falls back for a player who has left the room. */
export function nameFor(players: readonly PublicPlayer[], userId: string, meId: string | null, you?: string, lang: Lang = 'en'): string {
  if (userId === meId) return you ?? translate(lang, 'ca.you');
  const player = players.find((p) => p.userId === userId);
  if (!player) return translate(lang, 'ca.left');
  const bot = botTag(player, lang);
  return bot ? `${player.displayName} (${bot.toLowerCase()})` : player.displayName;
}

/** "16 called by Lena" / "16 auto-called for Theo" / "16 called by you". */
export function describeCall(call: CallRecord, players: readonly PublicPlayer[], meId: string | null, lang: Lang = 'en'): string {
  return `${call.number} ${callPhrase(call, players, meId, lang)}`;
}

/** "called by Lena" / "auto-called for Theo" / "called by you". */
export function callPhrase(call: CallRecord, players: readonly PublicPlayer[], meId: string | null, lang: Lang = 'en'): string {
  const mine = call.byUserId === meId;
  const who = mine ? '' : nameFor(players, call.byUserId, meId, undefined, lang);
  const key = call.auto ? (mine ? 'ca.autoYou' : 'ca.autoFor') : mine ? 'ca.byYou' : 'ca.by';
  return translate(lang, key, { who });
}

/**
 * Called panel: the latest ball, who called it, earlier calls (newest first,
 * auto calls dashed), and the count, which opens the full history.
 */
@Component({
  selector: 'app-called-numbers',
  imports: [IconComponent, TPipe],
  host: { style: 'display:contents' },
  template: `
    <section class="called" [attr.aria-label]="'ca.label' | t">
      @for (c of latestList(); track c.at) {
        <div class="ball" [class.ball--auto]="c.auto" aria-hidden="true">{{ c.number }}</div>
      } @empty {
        <div class="ball ball--empty" aria-hidden="true">–</div>
      }
      <div class="called__info">
        @if (latest(); as c) {
          <p class="called__by">
            @if (c.auto) {<svg icon="bolt" class="ic--xs" />}
            <span><b>{{ c.number }}</b> {{ phrase(c) }}</span>
          </p>
        } @else {
          <p class="called__by"><span>{{ 'ca.none' | t }}</span></p>
        }
        @if (history().length) {
          <ol class="hist" [attr.aria-label]="'ca.earlier' | t">
            @for (c of history(); track c.at) {
              <li class="num" [class.is-auto]="c.auto">{{ c.number }}</li>
            }
          </ol>
        }
      </div>
      <button type="button" class="called__n num" [attr.aria-label]="'ca.showAll' | t: { n: count(), max: total() }" (click)="showAll.emit()">
        {{ count() }}<small>{{ 'ca.of' | t: { max: total() } }}</small>
      </button>
      <button type="button" class="btn btn--sm game__calls-all" (click)="showAll.emit()"><svg icon="list" />{{ 'ca.allCalls' | t }}</button>
    </section>
    <p class="vh" role="status" aria-live="polite">{{ announcement() }}</p>
  `,
  // One compact row on phones; a card with the full recent history in the desktop side column.
  encapsulation: ViewEncapsulation.None,
  styles: `
    .game .called{gap:10px}
    .game .ball{width:44px;height:44px;font-size:18px}
    .game .called__by{margin-bottom:3px;white-space:nowrap}
    .game .called__by span{min-width:0;overflow:hidden;text-overflow:ellipsis}
    .game .hist li{width:26px;height:26px}
    .game__calls-all{display:none}
    @media (min-height:561px){@container app (min-width:880px){
      .game .called{flex-direction:column;align-items:stretch;padding:16px;background:var(--paper);border:var(--bw-line) solid var(--line);border-radius:18px}
      .game .ball{width:56px;height:56px;font-size:21px}
      .game .called__by{white-space:normal}
      /* Two rows of the newest calls at most, so the side column never scrolls; "All calls" has the rest. */
      .game .hist{flex-wrap:wrap;-webkit-mask:none;mask:none;max-height:61px}
      .game .hist li{width:28px;height:28px}
      .game .called__n{display:none}
      .game__calls-all{display:flex}
    }}
    @media (min-height:561px) and (max-height:650px){@container app (min-width:880px){
      .game .called{gap:8px;padding:12px}
      .game .ball{width:44px;height:44px;font-size:18px}
      .game .hist{max-height:28px}
    }}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CalledNumbersComponent {
  /** Calls in order (oldest first, as the server sends them). */
  readonly calls = input<CallRecord[]>([]);
  readonly players = input<PublicPlayer[]>([]);
  readonly meId = input<string | null>(null);
  readonly total = input(TOTAL);
  readonly showAll = output<void>();
  private readonly i18n = inject(I18nService);

  readonly latest = computed<CallRecord | null>(() => this.calls().at(-1) ?? null);
  /** Single-item list so the @for re-creates the ball (and replays its pop) on every new number. */
  readonly latestList = computed(() => {
    const c = this.latest();
    return c ? [c] : [];
  });
  /** Everything before the latest, newest first. */
  readonly history = computed(() => this.calls().slice(0, -1).reverse());
  readonly count = computed(() => this.calls().length);
  readonly announcement = computed(() => {
    const c = this.latest();
    if (!c) return '';
    const lang = this.i18n.lang();
    return `${describeCall(c, this.players(), this.meId(), lang)}. ${translate(lang, 'ca.countOf', { n: this.count(), max: this.total() })}.`;
  });

  phrase(call: CallRecord): string {
    return callPhrase(call, this.players(), this.meId(), this.i18n.lang());
  }
}

export interface CallsDialogData {
  state: Signal<PublicPartyState | null>;
  meId: string | null;
  /** The room's rules in one line ("15 s turns · Fast bots"): phones show it here, not over the board. */
  summary?: Signal<string>;
}

/** Full call history, oldest first, live while open. */
@Component({
  selector: 'app-calls-dialog',
  imports: [DialogShellComponent, TPipe],
  template: `
    <app-dialog-shell closable [heading]="'ca.countOf' | t: { n: count(), max: total() }">
      {{ 'ca.order' | t }}
      <div dialogExtra class="calls-dialog">
        @if (data.summary?.(); as rules) {<p class="sm muted js-calls-rules">{{ rules }}</p>}
        @if (calls().length) {
          <ol class="calls">
            @for (c of calls(); track c.at; let i = $index) {
              <li [class.is-mine]="c.byUserId === data.meId && !c.auto" [class.is-auto]="c.auto" [attr.aria-label]="label(c, i)">
                <b class="num">{{ c.number }}</b>{{ shortName(c) }}
              </li>
            }
          </ol>
          <div class="legend" aria-hidden="true">
            <span><i class="m"></i>{{ 'ca.youCalled' | t }}</span><span><i></i>{{ 'ca.others' | t }}</span><span><i class="a"></i>{{ 'ca.autoCalled' | t }}</span>
          </div>
        } @else {
          <p class="muted">{{ 'ca.noneYet' | t }}</p>
        }
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="close()">{{ 'common.close' | t }}</button>
    </app-dialog-shell>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CallsDialogComponent {
  protected readonly data = inject<CallsDialogData>(DIALOG_DATA);
  private readonly ref = inject(DialogRef);
  private readonly i18n = inject(I18nService);
  readonly total = computed(() => {
    const size = boardSizeOf(this.data.state()?.settings);
    return size * size;
  });
  readonly calls = computed(() => this.data.state()?.calls ?? []);
  readonly count = computed(() => this.calls().length);
  private readonly players = computed(() => this.data.state()?.players ?? []);

  label(call: CallRecord, index: number): string {
    return `${index + 1}. ${describeCall(call, this.players(), this.data.meId, this.i18n.lang())}`;
  }

  shortName(call: CallRecord): string {
    const lang = this.i18n.lang();
    return nameFor(this.players(), call.byUserId, this.data.meId, translate(lang, 'common.you'), lang);
  }

  close(): void {
    this.ref.close();
  }
}
