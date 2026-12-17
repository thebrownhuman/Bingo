import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, Signal, computed, inject } from '@angular/core';
import { boardSizeOf } from '../../core/game-rules';
import { goalOf, patternCells, patternOf } from '../../core/patterns';
import { BoardSize, PublicPartyState, TeamId } from '../../core/models';
import { MessageKey } from '../../i18n/messages';
import { teamOf, teamTag } from '../../core/teams';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { AvatarComponent } from '../../ui/avatar.component';
import { DialogShellComponent } from '../../ui/dialog-shell.component';

export interface TeamBoardsData {
  /** The live room state: the boards follow each call while the dialog is open. */
  state: Signal<PublicPartyState | null>;
  meId: string | null;
}

export interface TeamBoardView {
  userId: string;
  name: string;
  /** Join order, for the avatar colour. */
  seat: number;
  avatar: PublicPartyState['players'][number]['avatar'];
  lines: number;
  /** Lines that win this room's board (5, or 6 on 6x6). */
  toWin: number;
  quit: boolean;
  /** Board width in cells: 5, or 6 on a 6x6 board. */
  size: number;
  /** "3 of 5 lines", or "3 of 4 cells" in a pattern game. */
  countKey: MessageKey;
  /** `pat`: on the room's pattern (a pattern game only), outlined. */
  cells: { n: number | null; hit: boolean; pat: boolean }[];
  /** "Ann's board: 3 of 5 lines. Marked: 4, 9, 17." */
  label: string;
}

/**
 * Teams mode: your teammates' boards, live (the server sends them to you
 * alone, as of the last call: see `yourTeammates`). One board per slide,
 * swiped sideways when there are several, so it fits a phone.
 */
export function teamBoardViews(state: PublicPartyState | null, meId: string | null, lang: Lang = 'en'): TeamBoardView[] {
  if (!state?.yourTeammates?.length) return [];
  const called = new Set(state.calledNumbers);
  const pattern = patternOf(state.settings);
  const toWin = goalOf(boardSizeOf(state.settings), pattern);
  const countKey: MessageKey = pattern === 'classic' ? 'pl.linesOf' : 'pat.cellsOf';
  const size: BoardSize = boardSizeOf(state.settings);
  const patternSet = new Set(pattern === 'classic' ? [] : patternCells(pattern, size));
  return state.yourTeammates.flatMap((b) => {
    const seat = state.players.findIndex((p) => p.userId === b.userId);
    const p = state.players[seat];
    if (!p || p.userId === meId) return [];
    // A teammate's count always reaches you, Blind mode or not.
    const lines = Math.min(p.linesCompleted ?? 0, toWin);
    const marked = b.layout.filter((n): n is number => n !== null && called.has(n)).sort((x, y) => x - y);
    const label = translate(lang, marked.length ? 'tb.labelMarked' : 'tb.labelNone', {
      name: p.displayName,
      lines: translate(lang, countKey, { n: lines, max: toWin }),
      list: marked.join(', '),
    });
    return [
      {
        userId: p.userId,
        name: p.displayName,
        seat,
        avatar: p.avatar,
        lines,
        toWin,
        quit: p.quit,
        size: Math.max(1, Math.round(Math.sqrt(b.layout.length))),
        countKey,
        cells: b.layout.map((n, i) => ({ n, hit: n !== null && called.has(n), pat: patternSet.has(i) })),
        label: p.quit ? `${label} ${translate(lang, 'tb.quitGame')}` : label,
      },
    ];
  });
}

@Component({
  selector: 'app-team-boards',
  imports: [TPipe, DialogShellComponent, AvatarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell closable [heading]="heading()">
      <div dialogExtra class="tb">
        @if (boards().length) {
          <ul class="tb__track" [class.tb__track--one]="boards().length === 1" [attr.aria-label]="'tb.aria' | t">
            @for (b of boards(); track b.userId) {
              <li class="tb__slide js-team-board" [attr.data-user]="b.userId">
                <div class="tb__who">
                  <app-avatar size="sm" [name]="b.name" [seat]="b.seat" [avatar]="b.avatar" [away]="b.quit" />
                  <b class="tb__name">{{ b.name }}</b>
                  <span class="tb__lines js-team-lines">{{ (b.quit ? 'tb.quitLines' : b.countKey) | t: { n: b.lines, max: b.toWin } }}</span>
                </div>
                <div class="tb__board" role="img" [attr.aria-label]="b.label" [style.--n]="b.size">
                  @for (c of b.cells; track $index) {<i [class.h]="c.hit" [class.p]="c.pat">{{ c.n }}</i>}
                </div>
              </li>
            }
          </ul>
          @if (boards().length > 1) {<p class="sm muted tb__swipe">{{ 'tb.swipe' | t }}</p>}
        } @else {
          <p class="sm muted js-team-none">{{ 'tb.none' | t }}</p>
        }
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">{{ 'tb.done' | t }}</button>
    </app-dialog-shell>
  `,
  styles: `
    .tb{display:flex;flex-direction:column;gap:8px;min-width:0}
    .tb__track{list-style:none;margin:0;padding:0 0 4px;display:grid;grid-auto-flow:column;grid-auto-columns:min(86%,300px);gap:12px;
      overflow-x:auto;scroll-snap-type:x mandatory;overscroll-behavior-x:contain}
    .tb__track--one{grid-auto-columns:min(100%,300px);justify-content:center}
    .tb__slide{scroll-snap-align:center;display:flex;flex-direction:column;gap:8px;min-width:0}
    .tb__who{display:flex;align-items:center;gap:8px;min-width:0}
    .tb__name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tb__lines{margin-left:auto;flex:none;font-size:var(--fs-xs);font-weight:700;color:var(--ink-2)}
    .tb__board{display:grid;grid-template-columns:repeat(var(--n,5),1fr);gap:4px;padding:6px;background:var(--paper);border:var(--bw-line) solid var(--edge);border-radius:12px}
    .tb__board i{aspect-ratio:1;border-radius:6px;background:var(--inset);display:grid;place-items:center;font:600 15px/1 var(--font-display);font-style:normal;color:var(--ink-2)}
    .tb__board i.h{background:var(--red);color:#fff;border-radius:50%}
    .tb__board i.p{outline:2px dashed color-mix(in srgb,var(--ink-2) 45%,transparent);outline-offset:1px}
    .tb__swipe{margin:0;text-align:center}
  `,
})
export class TeamBoardsComponent {
  protected readonly data = inject<TeamBoardsData>(DIALOG_DATA);
  protected readonly ref = inject(DialogRef);
  private readonly i18n = inject(I18nService);

  readonly boards = computed(() => teamBoardViews(this.data.state(), this.data.meId, this.i18n.lang()));
  readonly heading = computed(() => {
    const s = this.data.state();
    const team: TeamId | null = s ? teamOf(s.players, this.data.meId) : null;
    return team ? this.i18n.t('tb.teamBoards', { team: teamTag(team, this.i18n.lang()) }) : this.i18n.t('tb.boards');
  });
}
