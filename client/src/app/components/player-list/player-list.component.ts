import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, Signal, computed, inject, input, output, ViewEncapsulation } from '@angular/core';
import { PartyStatus, PublicPartyState, PublicPlayer } from '../../core/models';
import { LINES_TO_WIN, Presence, boardSizeOf, linesToWinFor, presenceOf } from '../../core/game-rules';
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
  lines: number;
  /** Lines that win this room's board (5, or 6 on 6x6). */
  toWin: number;
}

export function playerRows(
  players: readonly PublicPlayer[],
  opts: { meId: string | null; adminUserId: string | null; currentTurnUserId: string | null; status: PartyStatus; linesToWin?: number },
): PlayerRow[] {
  const inGame = opts.status === 'in_progress';
  const toWin = opts.linesToWin ?? LINES_TO_WIN;
  return players.map((p, seat) => ({
    player: p,
    seat,
    isMe: p.userId === opts.meId,
    isHost: p.userId === opts.adminUserId,
    isGuest: p.guest === true,
    bot: botTag(p),
    isTurn: inGame && !p.quit && p.userId === opts.currentTurnUserId,
    presence: presenceOf(p),
    quit: p.quit,
    lines: Math.min(p.linesCompleted, toWin),
    toWin,
  }));
}

/** In-game status words, shared by the strip, its labels and the players dialog. */
export function gameStatus(r: PlayerRow): string {
  if (r.quit) return 'Quit · watching';
  if (r.presence === 'away') return 'Away · auto-calling';
  if (r.presence === 'dropped') return 'Reconnecting';
  return r.isTurn ? 'Calling now' : 'Online';
}

export function stripLabel(r: PlayerRow): string {
  const who = r.isMe ? `${r.player.displayName} (you)` : r.player.displayName;
  return `${who}${r.isHost ? ', host' : ''}${r.isGuest ? ', guest' : ''}${r.bot ? `, ${r.bot.toLowerCase()}` : ''}. ${gameStatus(r)}. ${r.lines} of ${r.toWin} lines.`;
}

/**
 * Why this player can't take over as host, or null when they can. Mirrors
 * the server's rule: an account player who is still in the game and here.
 */
export function hostBlock(p: PublicPlayer): string | null {
  if (p.guest) return "Guests can't host";
  if (p.bot) return "Bots can't host";
  if (p.quit) return 'Left the game';
  return presenceOf(p) === 'connected' ? null : 'Away right now';
}

const PIPS: Record<number, readonly number[]> = {};
/** One pip per winning line: [0..4] on 5x5, [0..5] on 6x6. */
export function pipsFor(toWin: number): readonly number[] {
  return (PIPS[toWin] ??= Array.from({ length: toWin }, (_, i) => i));
}

/** Lines that win in this room (absent settings: 5). */
export function linesToWinOf(state: Pick<PublicPartyState, 'settings'> | null | undefined): number {
  return linesToWinFor(boardSizeOf(state?.settings));
}

/**
 * Roster rows (`.plist`): room setup (ready state, open seats, invite) and
 * the in-game players dialog (presence, lines, remove). The host's kick
 * button never shows on their own row or on a player who already quit.
 */
@Component({
  selector: 'app-player-list',
  imports: [AvatarComponent, IconComponent],
  template: `
    <ul class="plist" [class.plist--setup]="inSetup()">
      @for (r of rows(); track r.player.userId) {
        <li class="prow">
          <app-avatar [name]="r.player.displayName" [seat]="r.seat" [avatar]="r.player.avatar" [turn]="r.isTurn" [away]="r.presence === 'away' || r.quit" [badges]="badges(r)" />
          <div class="prow__t">
            <span class="prow__n">
              {{ r.player.displayName }}
              @if (r.isMe) {<span class="chip chip--you">You</span>}
              @if (isChampion(r)) {<span class="chip chip--champ js-champ"><svg icon="crown" />Champion</span>}
              @if (r.isHost && inSetup()) {<span class="chip chip--host"><svg icon="crown" />Host</span>}
              @if (r.isGuest) {<span class="chip chip--guest">Guest</span>}
              @if (r.bot) {<span class="chip chip--bot">{{ r.bot }}</span>}
            </span>
            <span class="prow__s" [class.prow__s--ready]="inSetup() && !(r.presence === 'dropped' && !r.quit)">
              @if (r.presence === 'dropped' && !r.quit) {
                <span class="spin" aria-hidden="true"></span>Reconnecting…
              } @else if (inSetup()) {
                {{ r.player.ready ? 'Board set' : 'Arranging their board…' }}
              } @else if (r.quit) {
                Quit · watching
              } @else if (r.presence === 'away') {
                <span class="chip chip--away"><svg icon="wifi-off" />Away</span> turns auto-called
              } @else {
                Online{{ r.isTurn ? ' · calling now' : '' }}
              }
            </span>
          </div>
          @if (inSetup()) {
            @if (r.player.ready) {
              <span class="chip chip--ready prow__state"><svg icon="check" />Ready</span>
            } @else {
              <span class="chip prow__state">Arranging</span>
            }
          } @else {
            <span class="row pips-wrap" [attr.aria-label]="r.lines + ' of ' + r.toWin + ' lines'">
              <span class="pips" aria-hidden="true">@for (i of pips(r.toWin); track i) {<i [class.on]="i < r.lines"></i>}</span>
            </span>
          }
          @if (showMakeHost() && !r.isMe && !hostBlock(r.player)) {
            <button
              type="button"
              class="icon-btn icon-btn--plain js-make-host"
              [attr.aria-label]="'Make ' + r.player.displayName + ' the host'"
              (click)="makeHost.emit(r.player.userId)"
            >
              <svg icon="crown" />
            </button>
          }
          @if (showKick() && !r.isMe && !r.quit) {
            <button
              type="button"
              class="icon-btn icon-btn--plain icon-btn--danger js-kick"
              [attr.aria-label]="'Remove ' + r.player.displayName + (inSetup() ? ' from the party' : ' from this game')"
              (click)="kick.emit(r.player.userId)"
            >
              <svg icon="user-x" />
            </button>
          }
        </li>
      }
      @if (inSetup() && openSeats() > 0) {
        <li class="prow prow--open">
          <span class="seat" aria-hidden="true"><svg icon="plus" /></span>
          <div class="prow__t">
            <span class="prow__n prow__n--open">{{ openSeats() }} open {{ openSeats() === 1 ? 'seat' : 'seats' }}</span>
          </div>
          <button type="button" class="btn btn--sm" (click)="invite.emit()"><svg icon="share" />Invite</button>
        </li>
      }
    </ul>
  `,
  styles: `
    :host{display:block;width:100%;container:plist / inline-size}
    /* Long names (up to 40 characters, maybe with no space) wrap inside the row. */
    .prow__n{flex-wrap:wrap;row-gap:2px;overflow-wrap:anywhere}
    /*
     * Setup in a narrow list (phones, the desktop side column): the name and its
     * chips get the whole first line, and the Ready / Arranging chip goes under
     * it, beside the host's buttons. The chip says what the status line would,
     * so that line only shows when someone is reconnecting.
     */
    @container plist (max-width:399px){
      .plist--setup .prow:not(.prow--open){display:grid;grid-template-columns:auto auto minmax(0,1fr) auto auto;
        grid-template-areas:'av name name name name' 'av state . host kick' 'av status status status status';gap:6px 8px;align-items:center}
      .plist--setup .prow:not(.prow--open) > app-avatar{grid-area:av;align-self:start}
      .plist--setup .prow__t{display:contents}
      .plist--setup .prow__n{grid-area:name}
      .plist--setup .prow__s{grid-area:status}
      .plist--setup .prow__s--ready{display:none}
      .plist--setup .prow__state{grid-area:state;justify-self:start}
      .plist--setup .js-make-host{grid-area:host}
      .plist--setup .js-kick{grid-area:kick}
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
  readonly pips = pipsFor;
  protected readonly hostBlock = hostBlock;

  readonly inSetup = computed(() => this.status() === 'setup');
  readonly openSeats = computed(() => Math.max(0, this.maxPlayers() - this.players().length));
  readonly rows = computed(() =>
    playerRows(this.players(), {
      meId: this.meId(),
      adminUserId: this.adminUserId(),
      currentTurnUserId: this.currentTurnUserId(),
      status: this.status(),
      linesToWin: this.linesToWin(),
    }),
  );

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
  imports: [AvatarComponent],
  host: { style: 'display:contents' },
  template: `
    <ul class="players" aria-label="Players">
      <li class="players__title eyebrow">Players · {{ rows().length }}</li>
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
              <span class="pl__n">{{ r.isMe ? 'You' : r.player.displayName }}</span>
              <span class="pl__s">{{ status(r) }} · {{ r.lines }} of {{ r.toWin }}</span>
              <span class="pips" aria-hidden="true">@for (i of pips(r.toWin); track i) {<i [class.on]="i < r.lines"></i>}</span>
              @if (r.quit) {
                <span class="chip">Quit</span>
              } @else if (r.presence === 'away') {
                <span class="chip chip--away">Away</span>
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
    @media (min-height:561px){@container app (min-width:880px){
      .game .players{display:flex;flex-direction:column;gap:2px;padding:8px}
      .game .pl{flex-direction:row;align-items:center;gap:12px;padding:8px;text-align:left}
      .game .pl.is-turn{background:var(--warn-bg)}
      .game .pl .avatar{--size:40px}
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
  readonly pips = pipsFor;

  readonly rows = computed(() =>
    playerRows(this.players(), {
      meId: this.meId(),
      adminUserId: this.adminUserId(),
      currentTurnUserId: this.currentTurnUserId(),
      status: 'in_progress',
      linesToWin: this.linesToWin(),
    }),
  );

  label = stripLabel;
  status = gameStatus;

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
}

/** "Players · N" dialog from the strip (and the host's "Remove a player…"). */
@Component({
  selector: 'app-players-dialog',
  imports: [DialogShellComponent, PlayerListComponent, IconComponent],
  template: `
    <app-dialog-shell closable [heading]="'Players · ' + (state()?.players?.length ?? 0)">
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
            [showKick]="data.isHost() && s.status !== 'finished'"
            [showMakeHost]="data.isHost()"
            (kick)="data.kick($event)"
            (makeHost)="data.makeHost($event)"
          />
        }
        <p class="notice sm">
          <svg icon="info" /><span>Lost connection? Players get 30 seconds to come back. After that they show as Away: they keep their board,
            their turns are called for them, and they can still win.</span>
        </p>
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">Done</button>
    </app-dialog-shell>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayersDialogComponent {
  protected readonly data = inject<PlayersDialogData>(DIALOG_DATA);
  protected readonly ref = inject(DialogRef);
  readonly state = this.data.state;
  protected readonly toWinOf = linesToWinOf;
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
  imports: [DialogShellComponent, AvatarComponent, IconComponent],
  template: `
    <app-dialog-shell closable heading="Make someone else host">
      <div dialogExtra class="players-dialog">
        <p class="sm muted">The new host can start games, change settings, remove players, end the game and close the party. You stay in the room as a player.</p>
        <ul class="plist">
          @for (r of rows(); track r.player.userId) {
            <li class="prow">
              <app-avatar [name]="r.player.displayName" [seat]="r.seat" [avatar]="r.player.avatar" [away]="!!r.block" />
              <div class="prow__t">
                <span class="prow__n" [title]="r.player.displayName">{{ r.player.displayName }}</span>
                @if (r.block) {<span class="prow__s js-host-block">{{ r.block }}</span>}
              </div>
              @if (!r.block) {
                <button type="button" class="btn btn--sm js-pick-host" (click)="data.pick(r.player.userId)"><svg icon="crown" />Make host</button>
              }
            </li>
          } @empty {
            <li class="prow"><span class="prow__s">Nobody else is in the room yet.</span></li>
          }
        </ul>
      </div>
      <button dialogAction type="button" class="btn btn--block" (click)="ref.close()">Cancel</button>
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
  protected readonly rows = computed(() =>
    (this.data.state()?.players ?? [])
      .map((player, seat) => ({ player, seat, block: hostBlock(player) }))
      .filter((r) => r.player.userId !== this.data.meId),
  );
}
