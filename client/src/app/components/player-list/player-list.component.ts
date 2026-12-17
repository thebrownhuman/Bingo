import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, Signal, computed, inject, input, output, ViewEncapsulation } from '@angular/core';
import { PartyStatus, PublicPartyState, PublicPlayer, TEAM_IDS, TeamId } from '../../core/models';
import { otherTeam, teamName, teamTag } from '../../core/teams';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe, TnPipe } from '../../i18n/t.pipe';
import { translate, translatePlural } from '../../i18n/translate';
import { Lang } from '../../i18n/types';
import { LINES_TO_WIN, Presence, boardSizeOf, linesToWinFor, presenceOf } from '../../core/game-rules';
import { goalOf, isPatternGame, patternOf } from '../../core/patterns';
import { AvatarBadge, AvatarComponent } from '../../ui/avatar.component';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { botTag } from '../shared/bots';

export interface PlayerRow {
  player: PublicPlayer;
  /** Join order, for the avatar colour. */
  seat: number;
  isMe: boolean;
  isHost: boolean;
  /** Joined by invite link without an account. */
  isGuest: boolean;
  /** "Easy bot" for a practice bot, null for a person. */
  bot: string | null;
  isTurn: boolean;
  presence: Presence;
  quit: boolean;
  /** Completed lines, or null when a Blind game hides them from me (shown as "?"). */
  lines: number | null;
  /** Lines that win this room's board (5, or 6 on 6x6). */
  toWin: number;
  /** A pattern game: `lines` counts pattern cells, and `toWin` is the pattern's size. */
  cells?: boolean;
  /** Teams mode: Red or Blue; null outside teams. */
  team: TeamId | null;
}

/** The roster split by team (Red, then Blue), or one group with no team outside teams. */
export interface PlayerGroup {
  team: TeamId | null;
  rows: PlayerRow[];
}

export function groupByTeam(rows: PlayerRow[]): PlayerGroup[] {
  if (!rows.some((r) => r.team)) return [{ team: null, rows }];
  return TEAM_IDS.map((team) => ({ team, rows: rows.filter((r) => r.team === team) }));
}

export function playerRows(
  players: readonly PublicPlayer[],
  opts: { meId: string | null; adminUserId: string | null; currentTurnUserId: string | null; status: PartyStatus; linesToWin?: number; cells?: boolean; lang?: Lang },
): PlayerRow[] {
  const inGame = opts.status === 'in_progress';
  const toWin = opts.linesToWin ?? LINES_TO_WIN;
  return players.map((p, seat) => ({
    player: p,
    seat,
    isMe: p.userId === opts.meId,
    isHost: p.userId === opts.adminUserId,
    isGuest: p.guest === true,
    bot: botTag(p, opts.lang),
    isTurn: inGame && !p.quit && p.userId === opts.currentTurnUserId,
    presence: presenceOf(p),
    quit: p.quit,
    lines: p.linesCompleted === null ? null : Math.min(p.linesCompleted, toWin),
    toWin,
    ...(opts.cells ? { cells: true } : {}),
    team: p.team ?? null,
  }));
}

/** In-game status words, shared by the strip, its labels and the players dialog. */
export function gameStatus(r: PlayerRow, lang: Lang = 'en'): string {
  if (r.quit) return translate(lang, 'pl.quitWatching');
  if (r.presence === 'away') return translate(lang, 'pl.awayAuto');
  if (r.presence === 'dropped') return translate(lang, 'pl.reconnecting');
  return translate(lang, r.isTurn ? 'pl.callingNow' : 'pl.online');
}

export function stripLabel(r: PlayerRow, lang: Lang = 'en'): string {
  const who = r.isMe ? translate(lang, 'pl.nameYou', { name: r.player.displayName }) : r.player.displayName;
  const team = r.team ? `, ${teamTag(r.team, lang)}` : '';
  const host = r.isHost ? `, ${translate(lang, 'pl.hostWord')}` : '';
  const guest = r.isGuest ? `, ${translate(lang, 'pl.guestWord')}` : '';
  return `${who}${host}${guest}${r.bot ? `, ${r.bot.toLowerCase()}` : ''}${team}. ${gameStatus(r, lang)}. ${linesLabel(r, lang)}.`;
}

/** "3 of 5 lines" ("3 of 4 cells" in a pattern game), or "Lines hidden until the end" in a Blind game. */
export function linesLabel(r: Pick<PlayerRow, 'lines' | 'toWin' | 'cells'>, lang: Lang = 'en'): string {
  if (r.lines === null) return translate(lang, 'pl.linesHidden');
  return translate(lang, r.cells ? 'pat.cellsOf' : 'pl.linesOf', { n: r.lines, max: r.toWin });
}

/**
 * Why this player can't take over as host, or null when they can. Mirrors
 * the server's rule: an account player who is still in the game and here.
 */
export function hostBlock(p: PublicPlayer, lang: Lang = 'en'): string | null {
  if (p.guest) return translate(lang, 'pl.noGuestHost');
  if (p.bot) return translate(lang, 'pl.noBotHost');
  if (p.quit) return translate(lang, 'pl.leftGame');
  return presenceOf(p) === 'connected' ? null : translate(lang, 'pl.awayNow');
}

const PIPS: Record<number, readonly number[]> = {};
/** Most pips a row shows: a bigger goal (a pattern's cells) is shown in steps. */
export const MAX_PIPS = 6;

/** One pip per winning line: [0..4] on 5x5, [0..5] on 6x6; at most MAX_PIPS for a pattern's cells. */
export function pipsFor(toWin: number): readonly number[] {
  const n = Math.min(toWin, MAX_PIPS);
  return (PIPS[n] ??= Array.from({ length: n }, (_, i) => i));
}

/** Pips lit for `lines` of `toWin`: one each up to MAX_PIPS, in proportion beyond. */
export function pipsLit(lines: number | null, toWin: number): number {
  const n = lines ?? 0;
  return toWin <= MAX_PIPS ? n : Math.floor((n * MAX_PIPS) / toWin);
}

/** What the room's counts go up to (lines, or a pattern's cells; absent settings: 5). */
export function goalOfState(state: Pick<PublicPartyState, 'settings'> | null | undefined): number {
  return goalOf(boardSizeOf(state?.settings), patternOf(state?.settings));
}

/** Lines that win in this room (absent settings: 5). */
export function linesToWinOf(state: Pick<PublicPartyState, 'settings'> | null | undefined): number {
  return linesToWinFor(boardSizeOf(state?.settings));
}

/**
 * Roster rows (`.plist`): room setup (ready state, open seats, invite) and
 * the in-game players dialog (presence, lines, remove). The host's kick
 * button never shows on their own row or on a player who already quit.
 * In teams mode the rows come under a Red and a Blue heading, each name
 * wears its team chip, and in setup the host can move anyone to the other team.
 */
@Component({
  selector: 'app-player-list',
  imports: [TPipe, TnPipe, AvatarComponent, IconComponent],
  template: `
    <ul class="plist" [class.plist--setup]="inSetup()">
      @for (g of groups(); track g.team) {
      @if (g.team; as t) {
        <li class="plist__team js-team-head" [attr.data-team]="t">
          <span class="plist__swatch" aria-hidden="true"></span>{{ teamTagOf(t) }} · {{ g.rows.length }}
        </li>
        @if (!g.rows.length) {
          <li class="prow prow--team-empty js-team-empty"><span class="prow__s">{{ 'pl.teamEmpty' | t }}{{ showTeamMove() ? ' ' + i18n.t('pl.teamEmptyMove') : '' }}</span></li>
        }
      }
      @for (r of g.rows; track r.player.userId) {
        <li class="prow">
          <app-avatar [name]="r.player.displayName" [seat]="r.seat" [avatar]="r.player.avatar" [turn]="r.isTurn" [away]="r.presence === 'away' || r.quit" [badges]="badges(r)" />
          <div class="prow__t">
            <span class="prow__n">
              {{ r.player.displayName }}
              @if (r.isMe) {<span class="chip chip--you">{{ 'pl.you' | t }}</span>}
              @if (isChampion(r)) {<span class="chip chip--champ js-champ"><svg icon="crown" />{{ 'pl.champion' | t }}</span>}
              @if (r.isHost && inSetup()) {<span class="chip chip--host"><svg icon="crown" />{{ 'pl.host' | t }}</span>}
              @if (r.isGuest) {<span class="chip chip--guest">{{ 'pl.guest' | t }}</span>}
              @if (r.bot) {<span class="chip chip--bot">{{ r.bot }}</span>}
              @if (r.team) {<span class="chip chip--team js-team-chip" [attr.data-team]="r.team">{{ teamLabel(r.team) }}</span>}
            </span>
            <span class="prow__s" [class.prow__s--ready]="inSetup() && !(r.presence === 'dropped' && !r.quit)">
              @if (r.presence === 'dropped' && !r.quit) {
                <span class="spin" aria-hidden="true"></span>{{ 'pl.reconnectingDots' | t }}
              } @else if (inSetup()) {
                {{ (r.player.ready ? 'pl.boardSet' : 'pl.arrangingTheirs') | t }}
              } @else if (r.quit) {
                {{ 'pl.quitWatching' | t }}
              } @else if (r.presence === 'away') {
                <span class="chip chip--away"><svg icon="wifi-off" />{{ 'pl.away' | t }}</span> {{ 'pl.turnsAuto' | t }}
              } @else {
                {{ (r.isTurn ? 'pl.onlineTurn' : 'pl.online') | t }}
              }
            </span>
          </div>
          @if (inSetup()) {
            @if (r.player.ready) {
              <span class="chip chip--ready prow__state"><svg icon="check" />{{ 'pl.ready' | t }}</span>
            } @else {
              <span class="chip prow__state">{{ 'pl.arranging' | t }}</span>
            }
          } @else {
            <span class="row pips-wrap" [class.js-lines-hidden]="r.lines === null" [attr.aria-label]="linesText(r)">
              @if (r.lines === null) {<b class="pips__q" aria-hidden="true">?</b>}
              <span class="pips" [class.pips--hidden]="r.lines === null" aria-hidden="true">@for (i of pips(r.toWin); track i) {<i [class.on]="i < lit(r.lines, r.toWin)"></i>}</span>
            </span>
          }
          @if (showTeamMove() && inSetup() && r.team; as t) {
            <button
              type="button"
              class="btn btn--sm prow__move js-team-move"
              [attr.data-to]="other(t)"
              [attr.aria-label]="'pl.moveTo' | t: { name: r.player.displayName, team: teamLabel(other(t)) }"
              (click)="moveTeam.emit({ userId: r.player.userId, team: other(t) })"
            >
              <svg icon="arrow" class="ic--sm" />{{ teamLabel(other(t)) }}
            </button>
          }
          @if (showMakeHost() && !r.isMe && !blockOf(r.player)) {
            <button
              type="button"
              class="icon-btn icon-btn--plain js-make-host"
              [attr.aria-label]="'pl.makeHostAria' | t: { name: r.player.displayName }"
              (click)="makeHost.emit(r.player.userId)"
            >
              <svg icon="crown" />
            </button>
          }
          @if (showKick() && !r.isMe && !r.quit) {
            <button
              type="button"
              class="icon-btn icon-btn--plain icon-btn--danger js-kick"
              [attr.aria-label]="(inSetup() ? 'pl.removeParty' : 'pl.removeGame') | t: { name: r.player.displayName }"
              (click)="kick.emit(r.player.userId)"
            >
              <svg icon="user-x" />
            </button>
          }
        </li>
      }
      }
      @if (inSetup() && openSeats() > 0) {
        <li class="prow prow--open">
          <span class="seat" aria-hidden="true"><svg icon="plus" /></span>
          <div class="prow__t">
            <span class="prow__n prow__n--open">{{ 'pl.openSeats' | tn: openSeats() }}</span>
          </div>
          <button type="button" class="btn btn--sm" (click)="invite.emit()"><svg icon="share" />{{ 'pl.invite' | t }}</button>
        </li>
      }
    </ul>
  `,
  styles: `
    :host{display:block;width:100%;container:plist / inline-size}
    /* Long names (up to 40 characters, maybe with no space) wrap inside the row. */
    .prow__n{flex-wrap:wrap;row-gap:2px;overflow-wrap:anywhere}
    .plist__team{display:flex;align-items:center;gap:8px;padding:10px 0 2px;font-size:var(--fs-xs);font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-2)}
    .plist__swatch{width:12px;height:12px;border-radius:50%;border:var(--bw-line) solid var(--edge);background:var(--team-red)}
    .plist__team[data-team="blue"] .plist__swatch{background:var(--team-blue)}
    .prow--team-empty{min-height:44px}
    .prow__move{flex:none}
    /*
     * Setup in a narrow list (phones, the desktop side column): the name and its
     * chips get the whole first line, and the Ready / Arranging chip goes under
     * it, beside the host's buttons. The chip says what the status line would,
     * so that line only shows when someone is reconnecting.
     */
    @container plist (max-width:399px){
      .plist--setup .prow:not(.prow--open):not(.prow--team-empty){display:grid;grid-template-columns:auto auto minmax(0,1fr) auto auto auto;
        grid-template-areas:'av name name name name name' 'av state . move host kick' 'av status status status status status';gap:6px 8px;align-items:center}
      .plist--setup .prow:not(.prow--open) > app-avatar{grid-area:av;align-self:start}
      .plist--setup .prow__t{display:contents}
      .plist--setup .prow__n{grid-area:name}
      .plist--setup .prow__s{grid-area:status}
      .plist--setup .prow__s--ready{display:none}
      .plist--setup .prow__state{grid-area:state;justify-self:start}
      .plist--setup .js-make-host{grid-area:host}
      .plist--setup .js-kick{grid-area:kick}
      .plist--setup .prow__move{grid-area:move}
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayerListComponent {
  readonly players = input.required<PublicPlayer[]>();
  readonly currentTurnUserId = input<string | null>(null);
  readonly adminUserId = input<string | null>(null);
  readonly meId = input<string | null>(null);
  readonly status = input<PartyStatus>('setup');
  /** Room cap: in setup the free seats show as one "N open seats" row with Invite. */
  readonly maxPlayers = input(0);
  /** Show the host-only kick button. */
  readonly showKick = input(false);
  readonly kick = output<string>();
  /** Show the host-only "Make host" button on players who can take over. */
  readonly showMakeHost = input(false);
  /** Who won the room's last series: crowned until the next game starts a new one. */
  readonly championIds = input<string[]>([]);
  /** Lines that win this room's board: 5, or 6 on 6x6. */
  readonly linesToWin = input(LINES_TO_WIN);
  readonly makeHost = output<string>();
  readonly invite = output<void>();
  /** Teams mode, host in setup: a button on each row moves that player to the other team. */
  readonly showTeamMove = input(false);
  readonly moveTeam = output<{ userId: string; team: TeamId }>();
  readonly pips = pipsFor;
  protected readonly lit = pipsLit;
  /** A pattern game: the counts are pattern cells. */
  readonly cells = input(false);
  protected readonly i18n = inject(I18nService);
  protected readonly other = otherTeam;
  protected linesText(r: PlayerRow): string {
    return linesLabel(r, this.i18n.lang());
  }
  protected blockOf(p: PublicPlayer): string | null {
    return hostBlock(p, this.i18n.lang());
  }
  protected teamLabel(t: TeamId): string {
    return teamName(t, this.i18n.lang());
  }
  protected teamTagOf(t: TeamId): string {
    return teamTag(t, this.i18n.lang());
  }

  readonly inSetup = computed(() => this.status() === 'setup');
  readonly openSeats = computed(() => Math.max(0, this.maxPlayers() - this.players().length));
  readonly rows = computed(() =>
    playerRows(this.players(), {
      meId: this.meId(),
      adminUserId: this.adminUserId(),
      currentTurnUserId: this.currentTurnUserId(),
      status: this.status(),
      linesToWin: this.linesToWin(),
      cells: this.cells(),
      lang: this.i18n.lang(),
    }),
  );
  readonly groups = computed(() => groupByTeam(this.rows()));

  isChampion(r: PlayerRow): boolean {
    return this.championIds().includes(r.player.userId);
  }

  badges(r: PlayerRow): AvatarBadge[] {
    const out: AvatarBadge[] = [];
    if (r.presence === 'dropped' && !r.quit) out.push('recon');
    else if (this.inSetup() && r.player.ready) out.push('ready');
    else if (!this.inSetup() && r.isHost) out.push('host');
    if (!this.inSetup() && r.presence === 'away' && !r.quit) out.push('away');
    return out.slice(0, 1);
  }
}

/** In-game strip of players; any tap opens the players dialog. */
@Component({
  selector: 'app-players-strip',
  imports: [TPipe, AvatarComponent],
  host: { style: 'display:contents' },
  template: `
    <ul class="players" [attr.aria-label]="'pl.players' | t">
      <li class="players__title eyebrow">{{ 'pl.playersN' | t: { n: rows().length } }}</li>
      @if (teamBoards() > 0) {
        <li>
          <button type="button" class="pl pl--team js-team-boards" [attr.data-team]="myTeam()" [attr.aria-label]="teamBoardsLabel()" (click)="openTeam.emit()">
            <span class="pl__team-ic" aria-hidden="true"><svg icon="eye" /></span>
            <span class="pl__t">
              <span class="pl__n">{{ 'pl.team' | t }}</span>
              <span class="pl__s">{{ 'pl.seeTeammates' | t }}</span>
            </span>
          </button>
        </li>
      }
      @for (r of rows(); track r.player.userId) {
        <li>
          <button type="button" class="pl" [class.is-turn]="r.isTurn" [class.is-hot]="hot().includes(r.player.userId)"
                  [attr.data-hot]="hot().includes(r.player.userId) ? 'true' : null" [attr.aria-label]="label(r)" (click)="open.emit()">
            <app-avatar
              [name]="r.player.displayName"
              [seat]="r.seat"
              [avatar]="r.player.avatar"
              [turn]="r.isTurn"
              [away]="r.presence === 'away' || r.quit"
              [badges]="badges(r)"
            />
            <span class="pl__t">
              <span class="pl__n">@if (r.team) {<i class="pl__dot" [attr.data-team]="r.team" aria-hidden="true"></i>}{{ r.isMe ? i18n.t('pl.you') : r.player.displayName }}</span>
              <span class="pl__s" [class.js-lines-hidden]="r.lines === null">{{ status(r) }} · {{ 'pf.badgeCount' | t: { n: r.lines ?? '?', max: r.toWin } }}</span>
              <span class="pips" [class.pips--hidden]="r.lines === null" aria-hidden="true">@for (i of pips(r.toWin); track i) {<i [class.on]="i < lit(r.lines, r.toWin)"></i>}</span>
              @if (r.quit) {
                <span class="chip">{{ 'pl.quit' | t }}</span>
              } @else if (r.presence === 'away') {
                <span class="chip chip--away">{{ 'pl.away' | t }}</span>
              }
            </span>
          </button>
        </li>
      }
    </ul>
  `,
  // One short strip on phones (sideways scroll for big rooms); a list in the desktop side column.
  encapsulation: ViewEncapsulation.None,
  styles: `
    .game .players{padding:6px 4px 4px;border-radius:14px}
    .game .pl{position:relative;gap:3px;padding:0}
    .game .pl .avatar{--size:30px}
    .game .pl__t{gap:3px}
    .game .pips i{width:5px;height:5px}
    .game .pl .chip{position:absolute;top:16px;left:50%;transform:translateX(-50%)}
    .game .pl__dot{display:inline-block;width:8px;height:8px;margin-right:3px;border-radius:50%;border:1px solid var(--edge);background:var(--team-red);vertical-align:1px}
    .game .pl__dot[data-team="blue"]{background:var(--team-blue)}
    .game .pl__team-ic{width:30px;height:30px;flex:none;border-radius:50%;display:grid;place-items:center;color:#fff;background:var(--team-red);border:var(--bw-edge) solid var(--edge)}
    .game .pl--team[data-team="blue"] .pl__team-ic{background:var(--team-blue)}
    .game .pl__team-ic .ic{width:16px;height:16px}
    @media (min-height:561px){@container app (min-width:880px){
      .game .players{display:flex;flex-direction:column;gap:2px;padding:8px}
      .game .pl{flex-direction:row;align-items:center;gap:12px;padding:8px;text-align:left}
      .game .pl.is-turn{background:var(--warn-bg)}
      .game .pl .avatar{--size:40px}
      .game .pl__team-ic{width:40px;height:40px}
      .game .pl__t{align-items:flex-start;flex:1}
      .game .pl__n{font-size:var(--fs-md)}
      .game .pl__s{display:block;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
      .game .pl.is-turn .pl__s{color:var(--warn-fg)}
      .game .pips i{width:6px;height:6px}
      .game .pl .chip{display:none}
      .game .players__title{display:block}
    }}
    @media (min-height:561px) and (max-height:800px){@container app (min-width:880px){.game .pl{padding:4px 8px}}}
    /* Wide but short windows: smaller rows ("N of 5" is still in the text), so 8 players fit. */
    @media (min-height:561px) and (max-height:650px){@container app (min-width:880px){
      .game .pl{padding:3px 8px}
      .game .pl .avatar{--size:32px}
      .game .pl__team-ic{width:32px;height:32px}
      .game .pips{display:none}
    }}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayersStripComponent {
  readonly players = input.required<PublicPlayer[]>();
  readonly currentTurnUserId = input<string | null>(null);
  readonly adminUserId = input<string | null>(null);
  readonly meId = input<string | null>(null);
  /** Rivals one line from winning (public line counts), marked on their row. */
  readonly hot = input<readonly string[]>([]);
  /** Lines that win this room's board: 5, or 6 on 6x6. */
  readonly linesToWin = input(LINES_TO_WIN);
  readonly open = output<void>();
  /** Teams mode: how many teammates' boards the server sent me; more than 0 shows the Team button. */
  readonly teamBoards = input(0);
  /** My team, for the Team button's colour. */
  readonly myTeam = input<TeamId | null>(null);
  readonly openTeam = output<void>();
  protected readonly i18n = inject(I18nService);
  protected readonly teamBoardsLabel = computed(() => {
    const lang = this.i18n.lang();
    const team = this.myTeam();
    const n = this.teamBoards();
    return translatePlural(lang, 'pl.seeBoard', n, { team: team ? teamTag(team, lang) : translate(lang, 'pl.teamWord') });
  });
  readonly pips = pipsFor;
  protected readonly lit = pipsLit;
  /** A pattern game: the counts are pattern cells. */
  readonly cells = input(false);

  readonly rows = computed(() =>
    playerRows(this.players(), {
      meId: this.meId(),
      adminUserId: this.adminUserId(),
      currentTurnUserId: this.currentTurnUserId(),
      status: 'in_progress',
      linesToWin: this.linesToWin(),
      cells: this.cells(),
      lang: this.i18n.lang(),
    }),
  );

  label = (r: PlayerRow): string => stripLabel(r, this.i18n.lang());
  status = (r: PlayerRow): string => gameStatus(r, this.i18n.lang());

  badges(r: PlayerRow): AvatarBadge[] {
    if (r.quit) return [];
    if (r.presence === 'away') return ['away'];
    if (r.presence === 'dropped') return ['recon'];
    return r.isHost ? ['host'] : [];
  }
}

export interface PlayersDialogData {
  state: Signal<PublicPartyState | null>;
  meId: string | null;
  isHost: Signal<boolean>;
  kick: (userId: string) => void;
  makeHost: (userId: string) => void;
  /** Teams mode: the host moves someone to the other team (setup only). */
  moveTeam?: (move: { userId: string; team: TeamId }) => void;
}

/** "Players · N" dialog from the strip (and the host's "Remove a player…"). */
@Component({
  selector: 'app-players-dialog',
  imports: [TPipe, DialogShellComponent, PlayerListComponent, IconComponent],
  template: `
    <app-dialog-shell closable [heading]="'pl.playersN' | t: { n: state()?.players?.length ?? 0 }">
      <div dialogExtra class="players-dialog">
        @if (state(); as s) {
          <app-player-list
            [players]="s.players"
            [adminUserId]="s.adminUserId"
            [meId]="data.meId"
            [status]="s.status"
            [currentTurnUserId]="s.currentTurnUserId"
            [championIds]="s.series?.championUserIds ?? []"
            [linesToWin]="toWinOf(s)"
            [cells]="cellsOf(s)"
            [showKick]="data.isHost() && s.status !== 'finished'"
            [showMakeHost]="data.isHost()"
            [showTeamMove]="!!data.moveTeam && data.isHost() && s.teams === true"
            (kick)="data.kick($event)"
            (makeHost)="data.makeHost($event)"
            (moveTeam)="data.moveTeam?.($event)"
          />
        }
        <p class="notice sm">
          <svg icon="info" /><span>{{ 'pl.lostConn' | t }}</span>
        </p>
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">{{ 'pl.done' | t }}</button>
    </app-dialog-shell>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayersDialogComponent {
  protected readonly data = inject<PlayersDialogData>(DIALOG_DATA);
  protected readonly ref = inject(DialogRef);
  readonly state = this.data.state;
  protected readonly toWinOf = goalOfState;
  protected cellsOf(s: Pick<PublicPartyState, 'settings'>): boolean {
    return isPatternGame(s.settings);
  }
}

export interface HostPickerData {
  state: Signal<PublicPartyState | null>;
  meId: string | null;
  pick: (userId: string) => void;
}

/**
 * "Make someone else host" from the room menu: every other player, with a
 * Make host button for those who can take over and the reason for the rest.
 */
@Component({
  selector: 'app-host-picker-dialog',
  imports: [TPipe, DialogShellComponent, AvatarComponent, IconComponent],
  template: `
    <app-dialog-shell closable [heading]="'pl.pickHost' | t">
      <div dialogExtra class="players-dialog">
        <p class="sm muted">{{ 'pl.pickBody' | t }}</p>
        <ul class="plist">
          @for (r of rows(); track r.player.userId) {
            <li class="prow">
              <app-avatar [name]="r.player.displayName" [seat]="r.seat" [avatar]="r.player.avatar" [away]="!!r.block" />
              <div class="prow__t">
                <span class="prow__n" [title]="r.player.displayName">{{ r.player.displayName }}</span>
                @if (r.block) {<span class="prow__s js-host-block">{{ r.block }}</span>}
              </div>
              @if (!r.block) {
                <button type="button" class="btn btn--sm js-pick-host" (click)="data.pick(r.player.userId)"><svg icon="crown" />{{ 'pl.makeHost' | t }}</button>
              }
            </li>
          } @empty {
            <li class="prow"><span class="prow__s">{{ 'pl.nobodyElse' | t }}</span></li>
          }
        </ul>
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">{{ 'common.cancel' | t }}</button>
    </app-dialog-shell>
  `,
  styles: `
    .plist{container:hostpick / inline-size}
    /* Avatar, name, button: a long name (40 characters, maybe with no space) ends in an ellipsis; the button keeps its size. */
    @container hostpick (min-width:0px){
      .prow{display:grid;grid-template-columns:auto minmax(0,1fr) auto}
      .prow__n{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .prow__s{overflow-wrap:anywhere}
      .js-pick-host{flex:none}
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HostPickerDialogComponent {
  protected readonly data = inject<HostPickerData>(DIALOG_DATA);
  protected readonly ref = inject(DialogRef);
  protected readonly i18n = inject(I18nService);
  protected readonly rows = computed(() =>
    (this.data.state()?.players ?? [])
      .map((player, seat) => ({ player, seat, block: hostBlock(player, this.i18n.lang()) }))
      .filter((r) => r.player.userId !== this.data.meId),
  );
}
