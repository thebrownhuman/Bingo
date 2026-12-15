import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  ViewEncapsulation,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { GameTransport } from '../../core/game-transport';
import { SoundService } from '../../core/sound.service';
import { VoiceService } from '../../core/voice.service';
import { CallRecord, HINTS_PER_GAME, MIN_PLAYERS, PublicPartyState, PublicPlayer, TeamId } from '../../core/models';
import { emptyTeam, teamName } from '../../core/teams';
import { TeamBoardsComponent, TeamBoardsData } from '../../components/team-boards/team-boards.component';
import { FlashService } from '../../core/flash.service';
import { turnRemainingMs } from '../../core/socket-utils';
import { boardRows, boardSizeOf, boardSizeOfLayout, completedLines, isPaused, isSpeed, lettersFor, linesToWinFor, newCalls, presenceOf, turnSecondsOf } from '../../core/game-rules';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { BoardSetupComponent } from '../board-setup/board-setup.component';
import {
  PlayerListComponent,
  PlayersDialogComponent,
  HostPickerDialogComponent,
  HostPickerData,
  hostBlock,
  PlayersDialogData,
  PlayersStripComponent,
} from '../../components/player-list/player-list.component';
import { TurnBannerComponent } from '../../components/turn-banner/turn-banner.component';
import {
  CalledNumbersComponent,
  CallsDialogComponent,
  CallsDialogData,
} from '../../components/called-numbers/called-numbers.component';
import { GameOverComponent } from '../../components/game-over/game-over.component';
import { HowItEndedButtonComponent } from '../../components/how-it-ended/how-it-ended-button.component';
import { InviteActions, RoomInviteComponent } from '../../components/room-invite/room-invite.component';
import { RoomMenuComponent } from '../../components/room-menu/room-menu.component';
import { AutoStartComponent } from '../../components/auto-start/auto-start.component';
import { BLIND_NOTE, RoomSettingsComponent, roomSettingsOf, roomSettingsSummary } from '../../components/room-settings/room-settings.component';
import { ReactionsComponent } from '../../components/reactions/reactions.component';
import { TvHostService } from '../../components/tv-pair/tv-host.service';
import { openTvPairDialog } from '../../components/tv-pair/tv-pair-dialog.component';
import { InviteOnlineComponent } from '../../components/invite-online/invite-online.component';
import { GodModeBridge } from '../../components/god-mode/god-mode.bridge';
import { GodModeComponent } from '../../components/god-mode/god-mode.component';
import { Hint, HintComponent } from '../../components/hint/hint.component';
import { EdgeEffects } from '../../components/edge-effects/edge-effects';
import { GameFxComponent } from '../../components/edge-effects/game-fx.component';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { joinNames } from '../../components/shared/names';
import { AppDialog } from '../../ui/app-dialog.service';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { ToastService } from '../../ui/toast.service';
import { ButtonComponent } from '../../ui/button.component';
import { IconComponent } from '../../ui/icon.component';
import { ProgressComponent } from '../../ui/progress.component';

/** Server turn timeout, in seconds; the countdown ring is measured against this. */
/** The default turn limit; the room's own is in its settings. */
export const TURN_SECONDS = 30;

/** What the sound effect last saw, so only real changes (not a reload/resume) make noise. */
interface SoundSnapshot {
  roomCode: string;
  status: PublicPartyState['status'];
  calledCount: number;
  turnUserId: string | null;
  myLines: number;
}

/** One cell of the in-game board. */
export interface GameCell {
  index: number;
  number: number;
  kind: 'open' | 'pending' | 'hit' | 'plain';
  latest: boolean;
  /** Stamp rotation, stable per number. */
  rotate: string;
  label: string;
  /** Picked as the first cell of a God mode swap. */
  picked: boolean;
  /** God mode suggestions: the number to call. */
  tip: boolean;
  /** God mode suggestions: a number not to call. */
  avoid: boolean;
  /** God mode suggestions: one of the two cells to swap first. */
  swapTip: boolean;
  /** The fair hint I asked for this turn. */
  hint: boolean;
}


/** Deterministic "hand-stamped" tilt between -14 and 14 degrees. */
function stampTilt(n: number): string {
  return `${((n * 37) % 29) - 14}deg`;
}

/** "14", "14 and 5", "14, 5 and 9" */
function andList(items: string[]): string {
  return joinNames(items).replace(/ & ([^&]*)$/, ' and $1');
}

@Component({
  selector: 'app-game-room',
  imports: [
    AutoStartComponent,
    BoardSetupComponent,
    PlayerListComponent,
    PlayersStripComponent,
    TurnBannerComponent,
    CalledNumbersComponent,
    GameOverComponent,
    HowItEndedButtonComponent,
    RoomSettingsComponent,
    RoomInviteComponent,
    RoomMenuComponent,
    ReactionsComponent,
    GodModeComponent,
    HintComponent,
    ConnectionBannerComponent,
    ButtonComponent,
    IconComponent,
    ProgressComponent,
    InviteOnlineComponent,
    GameFxComponent,
  ],
  host: { style: 'display:contents' },
  providers: [GodModeBridge],
  // In-game layout. Lazy with this page, so it stays out of the initial bundle.
  encapsulation: ViewEncapsulation.None,
  styles: `
    /* The Speed badge beside the room code: bolt and word, the bolt alone on narrow phones. */
    .speedtag{flex:none;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border-radius:var(--r-pill);background:var(--mus);color:var(--on-mus);border:var(--bw-line) solid var(--edge);font-weight:700;font-size:var(--fs-sm)}
    @media (max-width:420px){.speedtag{padding:0 6px}.speedtag__t{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}}
    /* A hotspot game's lost link: a strip above the page, its button on the right. */
    .room__lan{flex:none;align-items:center;margin:var(--s-2) max(var(--s-4),env(safe-area-inset-right)) 0 max(var(--s-4),env(safe-area-inset-left))}
    .room__lan>span{flex:1}
    /* In a game nothing scrolls: the rows take what they need and the board is the
       largest square that fits what is left (container units on .game__play). */
    @media (max-height:700px){.topbar--game{height:calc(52px + env(safe-area-inset-top))}}
    @media (max-height:600px){.topbar--game{height:calc(48px + env(safe-area-inset-top))}}
    /* The narrowest phones: back, code, seats, invite, reactions and the menu share 320 px, so "Room" goes and the rest tightens a little (room bars only: these styles stay loaded after leaving). */
    /* Setup's bar has the most buttons (back, seats, invite, reactions, menu). On phones "Room" goes and the
       code takes the space left, shrinking a little for the widest codes (WWWW). */
    /* Blind mode badge: fixed size, so the bar never shifts once it shows. Icon only on phones. */
    .room-blind{flex:none;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border-radius:var(--r-pill);
      border:var(--bw-line) solid var(--edge);background:var(--inset);font-size:var(--fs-xs);font-weight:800;letter-spacing:.04em;text-transform:uppercase}
    @container app (max-width:439px){
      .room-blind{padding:0 6px}
      .room-blind__t{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
      .topbar--setup .room-id .eyebrow,.topbar--setup .spacer{display:none}
      .topbar--setup .room-id{flex:1 1 0;container-type:inline-size}
      .topbar--setup .room-id b{font-size:min(24px,21cqi)}
    }
    /* The narrowest phones: every room bar tightens (room bars only: these styles stay loaded after leaving). */
    @container app (max-width:359px){
      .topbar--room{gap:4px;padding-right:8px}
      .topbar--room .room-id .eyebrow,.topbar--room .spacer,.topbar--room .pill .ic{display:none}
      .topbar--room .room-id{flex:1 1 0;container-type:inline-size}
      .topbar--room .room-id b{font-size:min(20px,21cqi);letter-spacing:.02em}
      .topbar--room .icon-btn{width:40px;height:40px}
      .topbar--room .pill{height:40px;padding:0 10px}
      .topbar--room.topbar--back .icon-btn--plain{width:36px}
    }
    .main.game{gap:8px;padding-top:4px;padding-bottom:calc(8px + env(safe-area-inset-bottom))}
    .game__side{display:contents}
    .game__rules,.game__host,.game__quit-more,.board-head__t{display:none}
    .game__quit{padding:8px 12px;font-size:var(--fs-xs);align-items:center}
    .game__play{flex:1;min-height:0;container-type:size;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;--bs:min(100cqw,100cqh - 38px,560px)}
    .game .board-head{flex:none;width:var(--bs);min-height:32px;align-items:center;gap:6px;padding:0 2px;--ls:clamp(22px,var(--bs) * .08,34px)}
    @media (max-height:600px){.main.game{gap:6px}.game__play{gap:4px;--bs:min(100cqw,100cqh - 32px,560px)}.game .board-head{min-height:28px}}
    .game .letters{padding:0;gap:3px;grid-template-columns:repeat(5,var(--ls))}
    .game .letters.letters--6{grid-template-columns:repeat(6,var(--ls))}
    .game .letter{width:var(--ls);height:var(--ls);font-size:calc(var(--ls) * .5)}
    .game .board-head__lines{margin-left:auto;white-space:nowrap}
    .game .gm-hint{flex:1;min-width:0;margin:0;text-align:right;line-height:1.2;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .game .gm-act{font-size:var(--fs-sm);font-weight:600;font-variant-numeric:tabular-nums}
    .game .gm-act__btn{flex:none;height:28px;min-height:0;padding:0 10px}
    .game .hint-note{flex:1;min-width:0;margin:0;text-align:right;font-size:var(--fs-sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
    .game .board-wrap{flex:none;width:var(--bs)}
    .game .cell{font-size:clamp(16px,7cqw,40px)}
    .game .board--6 .cell{font-size:clamp(14px,5.8cqw,34px)}
    /* Phones on their side: board on the left at full height, everything else beside it. */
    @media (orientation:landscape) and (max-height:560px){
      .topbar--game{height:calc(46px + env(safe-area-inset-top))}
      .main.game{container-type:size;display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:repeat(4,auto) 1fr;gap:6px 14px;align-content:start;padding-bottom:calc(6px + env(safe-area-inset-bottom))}
      .game__play{display:contents}
      .game .board-wrap{grid-column:1;grid-row:1 / -1;width:min(100cqh,56cqw)}
      .game .board{--pad:8px;--gap:5px}
      .game .board-head{width:auto;min-width:0;--ls:26px}
      .game .turn,.game .called,.game__quit,.game .board-head{grid-column:2}
      .game .players{grid-column:2;grid-row:-2;align-self:end}
    }
    @media (min-height:561px){@container app (min-width:880px){
      .main.game{display:grid;grid-template-columns:clamp(232px,24cqw,300px) minmax(0,1fr) clamp(216px,20cqw,290px);grid-template-rows:minmax(0,1fr);gap:20px 32px;max-width:1220px;margin:0 auto;width:100%;padding-top:24px;padding-bottom:24px}
      .game__side{display:flex;flex-direction:column;gap:20px;min-height:0;overflow-y:auto}
      .game__rules{display:block}
      .game__quit-more{display:inline}
      .game__quit{font-size:var(--fs-sm)}
      .game__host{display:flex;flex-direction:column;gap:8px;margin-top:auto}
      .game__play{gap:8px;--bs:min(100cqw,100cqh - 40px,540px)}
      .game .players{align-self:start;max-height:100%;overflow-y:auto}
    }}
    @media (min-height:561px) and (max-height:800px){@container app (min-width:880px){
      .main.game{gap:16px 32px}
      .game__side{gap:12px}
      .game__host{flex-flow:row wrap}
      .game__host .btn{flex:1 1 auto;padding-inline:8px}
    }}
    @media (min-height:561px) and (max-height:650px){@container app (min-width:880px){
      .main.game{padding-top:12px;padding-bottom:12px}
      .game__side{gap:10px}
    }}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (state(); as s) {
      <header class="topbar topbar--room" [class.topbar--setup]="s.status === 'setup'" [class.topbar--back]="s.status === 'setup' && !isGuest()" [class.topbar--game]="s.status === 'in_progress'">
        @if (s.status === 'setup' && !isGuest()) {
          <button type="button" class="icon-btn icon-btn--plain" aria-label="Back to lobby, you stay in the room" (click)="backToLobby()">
            <svg icon="back" />
          </button>
        }
        <div class="room-id"><span class="eyebrow">Room</span><b>{{ s.roomCode }}</b></div>
        @if (speed()) {<span class="speedtag js-speed-badge" role="img" aria-label="Speed room: 10 second turns"><svg icon="bolt" class="ic--sm" /><span class="speedtag__t">Speed</span></span>}
        @if (s.settings?.blind) {
          <span class="room-blind js-blind-badge" [title]="blindNote" [attr.aria-label]="'Blind mode. ' + blindNote"><svg icon="eye" class="ic--sm" /><span class="room-blind__t">Blind</span></span>
        }
        <span class="spacer"></span>
        @if (s.status === 'setup') {
          <button type="button" class="pill" [attr.aria-label]="'Players: ' + s.players.length + ' of ' + s.maxPlayers + ' seats filled'" (click)="openPlayers()">
            <svg icon="users" />{{ s.players.length }}/{{ s.maxPlayers }}
          </button>
          @if (!s.daily && !offline) {
            <button type="button" class="icon-btn" aria-label="Invite players" (click)="openInvite()"><svg icon="share" /></button>
          }
          @if (lanHost()) {
            <button type="button" class="icon-btn js-lan-phones" aria-label="Add phones" (click)="openLanPairing()"><svg icon="devices" /></button>
          }
        } @else {
          <button type="button" class="pill" [attr.aria-label]="'Players: ' + s.players.length + ' players'" (click)="openPlayers()">
            <svg icon="users" />{{ s.players.length }}
          </button>
        }
        @if (!offline) {<app-reactions [roomCode]="s.roomCode" />}
        <app-room-menu
          [phase]="s.status"
          [isHost]="isHost()"
          [rules]="settingsSummary()"
          [hasQuit]="hasQuit()"
          [canAddBot]="canAddBot()"
          [tvScreens]="isHost() ? tvScreens() : 0"
          [canInvite]="(!s.daily && !offline) || lanHost()"
          [offline]="offline"
          (invite)="openInvite()"
          (showOnTv)="openTv()"
          (addBot)="addBot()"
          (removePlayer)="openPlayers()"
          (endGame)="confirmEndGame()"
          (makeHost)="openHostPicker()"
          (closeParty)="confirmCloseParty()"
          (quit)="confirmQuit()"
          (leave)="confirmLeave()"
        />
      </header>
      @if (!offline) {<app-connection-banner [inGame]="s.status === 'in_progress' && !hasQuit()" />}
      @if (lan?.problem(); as problem) {
        <p class="notice notice--error room__lan js-lan-problem" role="alert">
          <svg icon="wifi-off" /><span>{{ problem }}</span>
          <button type="button" class="btn btn--sm js-lan-fix" (click)="openLanPairing()">{{ lan!.role === 'host' ? 'Phones' : 'Scan again' }}</button>
        </p>
      }

      @switch (s.status) {
        @case ('setup') {
          @if (me()?.ready) {
            <main class="main room">
              <section class="room__head">
                @if (s.daily; as d) {<p class="eyebrow js-daily-room">Daily #{{ d.number }} · {{ d.ranked ? 'Ranked' : 'Practice' }}</p>}
                <h1 class="h1">{{ roomHeading() }}</h1>
                <p class="muted">{{ roomSub() }}</p>
                @if (s.players.length >= minPlayers) {
                  <app-progress [value]="readyCount()" [max]="s.players.length" label="Players ready" />
                }
              </section>
              <section class="card" aria-labelledby="room-players-h">
                <div class="card__head">
                  <h2 class="card__title" id="room-players-h">Players</h2>
                  <span class="chip">{{ s.players.length }} of {{ s.maxPlayers }} seats</span>
                </div>
                @if (canAddBot()) {
                  <button type="button" class="btn btn--sm room__addbot js-add-bot" [disabled]="busy()" (click)="addBot()"><svg icon="plus" />Add bot</button>
                }
                @if (canInviteOnline()) {<app-invite-online [roomCode]="s.roomCode" />}
                <app-player-list
                  [players]="s.players"
                  [adminUserId]="s.adminUserId"
                  [meId]="meId()"
                  status="setup"
                  [championIds]="s.series?.championUserIds ?? []"
                  [maxPlayers]="s.maxPlayers"
                  [showKick]="isHost()"
                  [showMakeHost]="isHost()"
                  [showTeamMove]="isHost() && s.teams === true"
                  (kick)="confirmKick($event)"
                  (makeHost)="confirmMakeHost($event)"
                  (moveTeam)="moveTeam($event)"
                  (invite)="openInvite()"
                />
              </section>
              <app-room-settings [roomCode]="s.roomCode" [settings]="s.settings" [canEdit]="isHost()" [series]="s.series" [showHints]="!s.daily && !offline" [showBoard]="!s.daily" [showSpeed]="!s.daily" [teams]="s.teams === true" [showTeams]="!s.daily" [showBlind]="!s.daily" />
              @if (!s.daily && !offline) {
              <section class="card card--flat card--tight room__invite-m">
                <div class="row">
                  <div class="grow">
                    <p class="eyebrow">Invite</p>
                    <p class="room__code">{{ s.roomCode }}</p>
                  </div>
                  <button type="button" class="btn btn--sm" (click)="invite.copyLink(s.roomCode)"><svg icon="copy" />Copy link</button>
                  <button type="button" class="icon-btn" aria-label="Show QR code" (click)="openInvite()"><svg icon="qr" /></button>
                </div>
              </section>
              }
              <div class="room__acts">
                @if (s.autoStartAt) {
                  <app-auto-start [roomCode]="s.roomCode" [at]="s.autoStartAt" [isHost]="isHost()" [busy]="busy()" (startNow)="startGame()" />
                } @else if (isHost()) {
                  <button type="button" class="btn btn--primary btn--block js-start" [busy]="busy()" [disabled]="!canStart()" (click)="startGame()">
                    @if (canStart()) {<svg icon="arrow" />}{{ startLabel() }}
                  </button>
                } @else {
                  <p class="notice" role="status">
                    <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span class="js-wait-note">{{ teamGap() ? 'Waiting for ' + hostName() + ' to put someone on the ' + teamGap() + ' team.' : s.autoStartHeld ? hostName() + ' will start the game.' : 'The game starts by itself once everyone is ready.' }}</span>
                  </p>
                }
                <button type="button" class="btn btn--ghost room__rearrange-m js-rearrange" (click)="confirmUnready()"><svg icon="shuffle" />Rearrange my board</button>
                <button type="button" class="btn btn--ghost btn--danger-text js-leave" (click)="confirmLeave()">Leave party</button>
              </div>
              <aside class="room__side">
                @if (!s.daily && !offline) {<app-room-invite [code]="s.roomCode" />}
                <section class="card card--flat" aria-labelledby="mine-h">
                  <div class="row room__mine">
                    <div class="mini" [class.mini--6]="s.yourLayout.length === 36" aria-hidden="true">
                      @for (n of s.yourLayout; track $index) {<i>{{ n }}</i>}
                    </div>
                    <div class="stack room__mine-t">
                      <h2 class="h3" id="mine-h">Your board is set</h2>
                      <p class="sm muted">Locked in until the game starts.</p>
                      <button type="button" class="btn btn--ghost" (click)="confirmUnready()">Rearrange</button>
                    </div>
                  </div>
                </section>
              </aside>
            </main>
          } @else {
            <main class="main setup">
              <app-board-setup [initialLayout]="s.yourLayout" [size]="boardSize()" [busy]="busy()" (ready)="submitReady($event)" />
              @if (canInviteOnline()) {
                <!-- Phones: the side column is hidden while arranging, so the host can call people in from here. -->
                <section class="card card--flat card--tight setup__invite-m" aria-label="Invite players">
                  <app-invite-online [roomCode]="s.roomCode" />
                </section>
              }
              <app-room-settings class="rs--mobile" [roomCode]="s.roomCode" [settings]="s.settings" [canEdit]="isHost()" [series]="s.series" [showHints]="!s.daily && !offline" [showBoard]="!s.daily" [showSpeed]="!s.daily" [teams]="s.teams === true" [showTeams]="!s.daily" [showBlind]="!s.daily" />
              <aside class="setup__side">
                <section class="card" aria-labelledby="ready-h">
                  <div class="card__head">
                    <h2 class="card__title" id="ready-h">Who's ready</h2>
                    <span class="chip">{{ readyCount() }} of {{ s.players.length }}</span>
                  </div>
                  @if (canAddBot()) {
                    <button type="button" class="btn btn--sm room__addbot js-add-bot" [disabled]="busy()" (click)="addBot()"><svg icon="plus" />Add bot</button>
                  }
                  @if (canInviteOnline()) {<app-invite-online [roomCode]="s.roomCode" />}
                  <app-player-list
                    [players]="s.players"
                    [adminUserId]="s.adminUserId"
                    [meId]="meId()"
                    status="setup"
                    [championIds]="s.series?.championUserIds ?? []"
                    [showKick]="isHost()"
                    [showMakeHost]="isHost()"
                    [showTeamMove]="isHost() && s.teams === true"
                    (kick)="confirmKick($event)"
                    (makeHost)="confirmMakeHost($event)"
                    (moveTeam)="moveTeam($event)"
                  />
                </section>
                <app-room-settings [roomCode]="s.roomCode" [settings]="s.settings" [canEdit]="isHost()" [series]="s.series" [showHints]="!s.daily && !offline" [showBoard]="!s.daily" [showSpeed]="!s.daily" [teams]="s.teams === true" [showTeams]="!s.daily" [showBlind]="!s.daily" />
                @if (!s.daily && !offline) {<app-room-invite [code]="s.roomCode" />}
              </aside>
            </main>
          }
        }
        @case ('in_progress') {
          <main class="main game" [attr.data-fx]="fx.level()" [attr.data-clock]="fx.clockWarm() ? 'warm' : null">
            <app-game-fx [oneAway]="fx.oneAway()?.numbers ?? null" [on]="fx.level() !== 'off'" />
            <div class="game__side">
              <app-turn-banner
                [isMyTurn]="isMyTurn()"
                [player]="turnPlayer()"
                [seat]="turnSeat()"
                [secondsLeft]="secondsLeft()"
                [totalSeconds]="turnSeconds()"
                [paused]="paused()"
                [pendingNumber]="pendingNumber()"
                [offline]="!transport.connected()"
                [speed]="speed()"
              />
              <p class="sm muted game__rules js-settings-summary">{{ settingsSummary() }}</p>
              <app-called-numbers [calls]="s.calls" [players]="s.players" [meId]="meId()" [total]="boardSize() * boardSize()" (showAll)="openCalls()" />
              @if (hasQuit()) {
                <p class="notice game__quit" role="status">
                  <svg icon="eye" /><span>You quit this game, so you're watching.<span class="game__quit-more"> It ends with a winner{{ s.hostLeft ? '' : ' or when the host ends it' }}.</span></span>
                </p>
              } @else if (isHost()) {
                <div class="game__host">
                  <button type="button" class="btn btn--sm" (click)="openPlayers()"><svg icon="user-x" />Remove a player</button>
                  <button type="button" class="btn btn--danger btn--sm js-end" (click)="confirmEndGame()"><svg icon="stop" />End game</button>
                </div>
              }
            </div>
            <div class="game__play">
              <div class="board-head" [class.is-frozen]="frozen()">
                <span class="board-head__t">Your board</span>
                <div class="letters" [class.letters--6]="boardSize() === 6" role="img" [attr.aria-label]="lettersLabel()">
                  @for (l of letters(); track $index) {<span class="letter" [class.is-on]="$index < myLines()">{{ l }}</span>}
                </div>
                <span class="board-head__lines" [class.vh]="godOn() || !!godAction() || !!activeHint()"><b>{{ myLines() }}</b> of {{ linesToWin() }} lines</span>
                @if (!activeHint()) {
                  @if (godAction(); as act) {
                    <p class="gm-hint gm-act js-gm-act" role="status">{{ act.text }}</p>
                    @if (act.swap) {<button type="button" class="btn btn--sm gm-act__btn js-gm-swap" [disabled]="frozen()" (click)="swapSuggested($event)">Swap</button>}
                  } @else if (godOn()) {<p class="gm-hint" role="status">Tap two numbers to swap</p>}
                }
                @if (activeHint(); as h) {<p class="hint-note js-hint-note" aria-hidden="true" [title]="h.reason"><strong>Try {{ h.number }}</strong> · {{ h.reason }}</p>}
                <p class="vh js-hint-sr" role="status">{{ hintSpoken() }}</p>
                @if (canHint()) {<app-hint [roomCode]="s.roomCode" [left]="hintsLeft()" [disabled]="frozen() || pendingNumber() !== null" (hint)="onHint($event)" />}
                @if (s.yourGodMode; as gm) {<app-god-mode [roomCode]="s.roomCode" [on]="gm.on" [suggest]="!!s.yourSuggestion" [tip]="suggestion()?.best ?? null"
                  [winPercent]="suggestion()?.winPercent ?? null" [gainPercent]="suggestion()?.gainPercent ?? null"
                  [swapTip]="!!suggestion()?.swap && gm.on" [swapLeft]="suggestion()?.swap?.left ?? 0"
                  [swapLog]="s.yourSwapLog ?? []" [calledNumbers]="s.calledNumbers" />}
              </div>
              <section class="board-wrap" [class.is-frozen]="frozen()" [class.fx-one-away]="!!fx.oneAway()"
                       [attr.data-one-away]="fx.oneAway() ? 'true' : 'false'" aria-label="Your board">
                <div class="board" [class.board--6]="gameRows().length === 6" role="grid" [attr.aria-label]="boardLabel()">
                  @for (row of gameRows(); track $index) {
                    <div role="row">
                      @for (c of row; track c.index) {
                        <span role="gridcell">
                          <button
                            type="button"
                            class="cell"
                            [class.is-open]="c.kind === 'open'"
                            [class.is-pending]="c.kind === 'pending'"
                            [class.is-hit]="c.kind === 'hit'"
                            [class.is-latest]="c.latest"
                            [style.--r]="c.rotate"
                            [class.is-swap]="godOn()"
                            [class.is-swap-pick]="c.picked"
                            [class.is-tip]="c.tip"
                            [class.is-avoid]="c.avoid"
                            [class.is-swap-tip]="c.swapTip"
                            [class.is-hint]="c.hint"
                            [class.is-near]="fx.nearCells().has(c.index)"
                            [class.is-key]="fx.keyCells().has(c.index)"
                            [class.is-spark]="fx.sparkCells().has(c.index)"
                            [attr.aria-label]="c.label"
                            [attr.aria-disabled]="c.kind === 'open' || godOn() ? null : 'true'"
                            [attr.aria-pressed]="godOn() ? c.picked : null"
                            [attr.aria-busy]="c.kind === 'pending' ? 'true' : null"
                            (click)="onCell(c, $event)"
                          >
                            <span>{{ c.number }}</span>
                          </button>
                        </span>
                      }
                    </div>
                  }
                  <svg class="strikes" [attr.viewBox]="'0 0 ' + gameRows().length + ' ' + gameRows().length" preserveAspectRatio="none" aria-hidden="true">
                    @for (line of strikes(); track $index) {
                      <svg:line [attr.x1]="line.from[0]" [attr.y1]="line.from[1]" [attr.x2]="line.to[0]" [attr.y2]="line.to[1]" pathLength="1" />
                    }
                  </svg>
                </div>
              </section>
            </div>
            <app-players-strip
              [players]="s.players"
              [adminUserId]="s.adminUserId"
              [meId]="meId()"
              [currentTurnUserId]="s.currentTurnUserId"
              [hot]="fx.hotIds()"
              [teamBoards]="s.yourTeammates?.length ?? 0"
              [myTeam]="me()?.team ?? null"
              [linesToWin]="linesToWin()"
              (open)="openPlayers()"
              (openTeam)="openTeamBoards()"
            />
          </main>
        }
        @case ('finished') {
          <app-game-over
            [players]="s.players"
            [winnerUserIds]="s.winnerUserIds"
            [finisherUserIds]="s.finisherUserIds ?? s.winnerUserIds"
            [teams]="s.teams === true"
            [meId]="meId()"
            [isHost]="isHost()"
            [guest]="isGuest()"
            [offline]="offline"
            [practice]="s.practice === true"
            [hostLeft]="s.hostLeft === true"
            [adminUserId]="s.adminUserId"
            [calls]="s.calls"
            [yourLayout]="s.yourLayout"
            [calledNumbers]="s.calledNumbers"
            [linesToWin]="linesToWin()"
            [series]="s.series ?? null"
            [daily]="s.daily ?? null"
            (dailyPractice)="practiceDaily()"
            (playAgain)="playAgain()"
            (backToLobby)="backToLobby()"
          >
            <app-how-it-ended-button
              overExtra
              [players]="s.players"
              [calls]="s.calls"
              [winnerUserIds]="s.winnerUserIds"
              [finisherUserIds]="s.finisherUserIds ?? s.winnerUserIds"
              [meId]="meId()"
              [replay]="s.yourReplay ?? null"
              [yourLayout]="s.yourLayout"
            />
          </app-game-over>
        }
      }
    } @else {
      <header class="topbar topbar--room">
        <div class="room-id"><span class="eyebrow">Room</span><b>{{ roomCode }}</b></div>
      </header>
      @if (!offline) {<app-connection-banner />}
      <main class="main" aria-busy="true">
        <p class="notice" role="status"><span class="spin" aria-hidden="true"></span><span>Joining room {{ roomCode }}…</span></p>
      </main>
    }
  `,
})
export class GameRoomComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sound = inject(SoundService);
  private readonly voice = inject(VoiceService);
  private readonly flash = inject(FlashService);
  private readonly dialogs = inject(AppDialog);
  private readonly closeGuard = inject(OverlayCloseGuard);
  private readonly toasts = inject(ToastService);
  protected readonly invite = inject(InviteActions);
  readonly auth = inject(AuthService);
  /** The server's socket, or the offline engine in this tab (see GameTransport). */
  readonly transport = inject(GameTransport);
  /** A game played in this tab against bots: no server, so no invites, TV, reactions or hints. */
  readonly offline = this.transport.offline === true;
  /** A hotspot game's links, on the host's phone or a guest's; null for other games. */
  readonly lan = this.transport.lan ?? null;
  /** This phone hosts a hotspot game: it adds phones where others invite. */
  readonly lanHost = computed(() => this.lan?.role === 'host' && this.lan.active());
  /** Where leaving the room goes: the lobby, or the offline games page. */
  private readonly home = this.transport.homeUrl ?? '/lobby';
  /** TV mode: pair a TV, and how many show this room (see components/tv-pair). */
  private readonly tvHost = inject(TvHostService);
  readonly tvScreens = computed(() => (this.state()?.roomCode ? this.tvHost.screens(this.state()!.roomCode) : 0));

  /** This room's turn limit (the default when an older server sends no settings). */
  readonly turnSeconds = computed(() => turnSecondsOf(roomSettingsOf(this.state())));
  /** A Speed room: 10 s turns, fast bots, the last 3 seconds stand out. */
  readonly speed = computed(() => isSpeed(this.state()?.settings));
  protected readonly blindNote = BLIND_NOTE;
  readonly settingsSummary = computed(() => {
    const s = this.state();
    return roomSettingsSummary(roomSettingsOf(s), !!s?.players.some((p) => p.bot));
  });
  readonly minPlayers = MIN_PLAYERS;
  /** The room's board: 5x5 (5 lines win) or 6x6 (6 lines win). */
  readonly boardSize = computed(() => boardSizeOf(this.state()?.settings));
  readonly linesToWin = computed(() => linesToWinFor(this.boardSize()));
  readonly letters = computed(() => lettersFor(this.boardSize()));

  roomCode = '';
  readonly busy = signal(false);
  /** The number whose call is in flight, shown as pending on the board and in the banner. */
  readonly pendingNumber = signal<number | null>(null);

  readonly state = this.transport.state;
  readonly meId = computed(() => this.transport.localPlayerId ?? this.auth.user?.userId ?? null);
  /** Whoever hosts this room right now: starts, ends, restarts and removes. */
  readonly isHost = computed(() => this.meId() !== null && this.meId() === this.state()?.adminUserId && !this.state()?.daily);
  /** Signed in with a guest pass: no lobby to step back to, so no back button. */
  readonly isGuest = computed(() => !this.offline && this.auth.isGuest);
  /** Host in setup with a free seat (a host is never a guest). */
  readonly canAddBot = computed(() => {
    const s = this.state();
    return !!s && s.status === 'setup' && this.isHost() && s.players.length < s.maxPlayers;
  });
  /** Host in setup, not a practice game, with a free seat: may invite everyone online. */
  readonly canInviteOnline = computed(() => {
    const s = this.state();
    return !this.offline && this.canAddBot() && !!s && s.practice !== true && !s.players.some((p) => p.bot);
  });
  readonly me = computed(() => this.state()?.players.find((p) => p.userId === this.meId()));
  readonly hasQuit = computed(() => this.me()?.quit ?? false);
  readonly hostName = computed(
    () => this.state()?.players.find((p) => p.userId === this.state()?.adminUserId)?.displayName ?? 'The host',
  );
  readonly isMyTurn = computed(() => {
    const s = this.state();
    return s?.status === 'in_progress' && s.currentTurnUserId !== null && s.currentTurnUserId === this.meId();
  });
  readonly turnPlayer = computed(() => this.state()?.players.find((p) => p.userId === this.state()?.currentTurnUserId) ?? null);
  readonly turnSeat = computed(() => {
    const s = this.state();
    return s ? Math.max(0, s.players.findIndex((p) => p.userId === s.currentTurnUserId)) : 0;
  });
  readonly paused = computed(() => {
    const s = this.state();
    return !!s && isPaused(s);
  });
  /** No input while we are offline (the server may have moved on) or while the game is paused. */
  readonly frozen = computed(() => !this.transport.connected() || this.paused());
  /** Board picks for the holder's swaps; only a holder ever loads the part that fills it. */
  protected readonly godBridge = inject(GodModeBridge);
  /** God mode is on for me in this game: board taps swap numbers instead of calling. */
  readonly godOn = computed(() => this.state()?.yourGodMode?.on === true && !this.hasQuit());
  /**
   * Suggestions (God mode): what to call, marked on my board only on my turn,
   * when it can be used; a swap to make, while God mode is on, on or off my
   * turn (swaps never wait for a turn).
   */
  readonly suggestion = computed(() => {
    const s = this.state();
    const sug = s?.yourGodMode && s.yourSuggestion && !this.hasQuit() ? s.yourSuggestion : null;
    if (!sug) return null;
    if (this.isMyTurn()) return sug;
    return sug.swap && this.godOn() ? { best: null, avoid: [], swap: sug.swap } : null;
  });
  /**
   * The one action suggestions lead with, above the board: the swap to make
   * (with a one-tap button), else the number to call with its win chance and
   * how much it beats the next best call by. Null for none.
   */
  readonly godAction = computed<{ text: string; swap: { a: number; b: number } | null } | null>(() => {
    const sug = this.suggestion();
    const layout = this.state()?.yourLayout ?? [];
    if (sug?.swap && this.godOn()) {
      const { a, b, left, wins } = sug.swap;
      const after = left > 1 ? ` · ${left} swaps left` : wins ? ' · completes your board' : '';
      return { text: `Swap ${layout[a]} ⇄ ${layout[b]}${after}`, swap: { a, b } };
    }
    if (sug?.best != null) {
      const pct = sug.winPercent !== undefined ? ` · ${sug.winPercent}%` : '';
      const gain = sug.winPercent !== undefined && sug.gainPercent ? ` · +${sug.gainPercent}` : '';
      return { text: `Call ${sug.best}${pct}${gain}`, swap: null };
    }
    return null;
  });

  /** The suggested swap, in one tap. */
  swapSuggested(event?: MouseEvent): void {
    const swap = this.godAction()?.swap;
    if (!swap || this.frozen() || this.closeGuard.isGhostClick(event)) return;
    this.godBridge.swapPair?.(swap.a, swap.b);
  }
  /** Hints are on in this game and it's my turn: the Hint button shows. Bots never ask. */
  readonly canHint = computed(() => !this.offline && !this.state()?.daily && (this.state()?.settings?.hints ?? 'off') !== 'off' && this.isMyTurn() && !this.hasQuit());
  /** Hints left this game, or null when unlimited. */
  readonly hintsLeft = computed(() =>
    this.state()?.settings?.hints === 'unlimited' ? null : Math.max(0, HINTS_PER_GAME - (this.me()?.hintsUsed ?? 0)),
  );
  /** The last hint I got, and the position it was for (my board and the calls so far). */
  private readonly hintGot = signal<(Hint & { at: string }) | null>(null);
  private positionKey(): string {
    const s = this.state();
    return s ? `${s.yourLayout.join(',')}|${s.calledNumbers.join(',')}` : '';
  }
  /** Marked on my board until I call (or the turn moves on). */
  readonly activeHint = computed<Hint | null>(() => {
    const h = this.hintGot();
    if (!h || !this.isMyTurn() || this.hasQuit() || h.at !== this.positionKey()) return null;
    return this.state()!.calledNumbers.includes(h.number) ? null : h;
  });
  readonly hintSpoken = computed(() => {
    const h = this.activeHint();
    return h ? `Hint: call ${h.number}. It ${h.reason}.` : '';
  });

  onHint(hint: Hint): void {
    this.hintGot.set({ ...hint, at: this.positionKey() });
  }

  readonly readyCount = computed(() => this.state()?.players.filter((p) => p.ready).length ?? 0);
  readonly allReady = computed(() => {
    const players = this.state()?.players ?? [];
    return players.length > 0 && players.every((p) => p.ready);
  });
  /** Teams mode: the team with nobody on it yet ("Blue"), or '' when both have players or teams are off. */
  readonly teamGap = computed(() => {
    const s = this.state();
    if (s?.teams !== true) return '';
    const team = emptyTeam(s.players);
    return team ? teamName(team) : '';
  });
  /** Game rules: at least two players, all of them ready, and in teams mode a player on each team. */
  readonly canStart = computed(() => this.allReady() && (this.state()?.players.length ?? 0) >= MIN_PLAYERS && !this.teamGap());
  readonly startLabel = computed(() => {
    const players = this.state()?.players ?? [];
    const missing = MIN_PLAYERS - players.length;
    if (missing > 0) return `Need ${missing} more player${missing === 1 ? '' : 's'}`;
    if (this.teamGap()) return `${this.teamGap()} team needs a player`;
    const waiting = players.filter((p) => !p.ready).map((p) => p.displayName);
    if (waiting.length === 0) return 'Start game';
    return waiting.length > 2 ? `Waiting on ${waiting.length} players` : `Waiting on ${andList(waiting)}`;
  });
  readonly roomHeading = computed(() => {
    const s = this.state();
    const count = s?.players.length ?? 0;
    if (count < MIN_PLAYERS) return 'Invite your friends';
    if (s?.autoStartAt) return "Everyone's ready";
    if (s && count >= s.maxPlayers && this.allReady()) return "Everyone's in";
    return !this.isHost() && s?.autoStartHeld ? `Waiting for ${this.hostName()} to start` : 'Waiting for boards';
  });
  readonly roomSub = computed(() => {
    const s = this.state();
    if (!s) return '';
    const count = s.players.length;
    if (count < MIN_PLAYERS) return 'You need at least one more player to start.';
    if (s.autoStartAt) return 'The game starts in a few seconds.';
    if (count >= s.maxPlayers && this.allReady()) return `${count} of ${s.maxPlayers} seats filled, all ready.`;
    return `${this.readyCount()} of ${count} players ready.${this.isHost() ? '' : " You're ready."}`;
  });

  /** My board in play, cell by cell. */
  readonly gameCells = computed<GameCell[]>(() => {
    const s = this.state();
    if (!s || s.status !== 'in_progress') return [];
    const called = new Set(s.calledNumbers);
    const latest = s.calledNumbers.at(-1) ?? null;
    const pending = this.pendingNumber();
    const canCall = this.isMyTurn() && !this.hasQuit() && !this.frozen() && pending === null && !this.busy();
    const swapping = this.godOn();
    const pickedIndex = swapping ? this.godBridge.picked() : null;
    const suggestion = this.suggestion();
    const avoid = new Set(suggestion?.avoid ?? []);
    const swapTip = swapping && suggestion?.swap ? [suggestion.swap.a, suggestion.swap.b] : [];
    const hinted = this.activeHint()?.number ?? null;
    return s.yourLayout.map((n, index) => {
      const number = n ?? 0;
      let kind: GameCell['kind'];
      let label: string;
      if (called.has(number)) {
        kind = 'hit';
        label = `${number}, called`;
      } else if (pending === number) {
        kind = 'pending';
        label = `Calling ${number}`;
      } else if (canCall) {
        kind = 'open';
        label = `Call ${number}`;
      } else {
        kind = 'plain';
        label = `${number}, not called`;
      }
      const picked = pickedIndex === index;
      if (swapping) {
        label = picked ? `${number}, picked to swap` : pickedIndex === null ? `Pick ${number} to swap` : `Swap with ${number}`;
      }
      const uncalled = kind !== 'hit';
      const tip = uncalled && suggestion?.best === number;
      const shun = uncalled && !tip && avoid.has(number);
      const hint = uncalled && hinted === number;
      if (hint && !swapping) label += ', the hint';
      return { index, number, kind, latest: number === latest, rotate: stampTilt(number), label, picked, tip, avoid: shun, swapTip: swapTip.includes(index), hint };
    });
  });
  readonly gameRows = computed(() => {
    const cells = this.gameCells();
    const size = boardSizeOfLayout(cells);
    return cells.length === size * size ? boardRows(size).map((row) => row.map((i) => cells[i])) : [];
  });
  readonly strikes = computed(() => {
    const s = this.state();
    return s ? completedLines(s.yourLayout, s.calledNumbers) : [];
  });
  readonly myLines = computed(() => Math.min(this.me()?.linesCompleted ?? 0, this.linesToWin()));
  readonly lettersLabel = computed(() => {
    const n = this.myLines();
    const of = this.linesToWin();
    return n ? `${n} of ${of} lines: ${this.letters().slice(0, n).join(', ')}` : `0 of ${of} lines`;
  });
  readonly boardLabel = computed(() => {
    const n = this.myLines();
    let tail = '';
    if (!this.transport.connected()) tail = ' Reconnecting, so the board is frozen.';
    else if (this.paused()) tail = ' Game paused.';
    else if (this.pendingNumber() !== null) tail = ` Calling ${this.pendingNumber()}.`;
    else if (this.isMyTurn() && !this.hasQuit()) tail = ' Your turn: pick a number.';
    return `Your board. ${n} ${n === 1 ? 'line' : 'lines'} done.${tail}`;
  });

  /** Ticks every second while the countdown is on screen, driving the ring. */
  private readonly now = signal(Date.now());
  private tick: ReturnType<typeof setInterval> | null = null;
  /**
   * Local-clock deadline for the current turn. Re-derived on every state
   * push: with the server's clock offset when known (`serverNow`), else
   * against the local clock. Either way the remaining time is clamped to the
   * turn length, so skew can't show more than a full turn.
   */
  private readonly localTurnDeadline = signal<number | null>(null);
  readonly secondsLeft = computed(() => {
    const deadline = this.localTurnDeadline();
    if (deadline === null || this.state()?.status !== 'in_progress') return null;
    return Math.max(0, (deadline - this.now()) / 1000);
  });

  /** One away, rival close, the warm clock and line sparkles (see EdgeEffects). */
  readonly fx = new EdgeEffects({
    state: this.state,
    meId: this.meId,
    myClock: computed(() => this.isMyTurn() && !this.hasQuit() && this.pendingNumber() === null),
    secondsLeft: this.secondsLeft,
  });
  private readonly browser = inject(BROWSER_WINDOW);

  /** Last host seen for this room, so a host hand-off can be announced. */
  private lastHost: { roomCode: string; adminUserId: string; players: PublicPlayer[] } | null = null;
  /** The last "Room update" toast, so a host hand-over can replace it with one fuller toast. */
  private noticeToast: number | null = null;
  /** Last calls seen for this room, so only fresh auto-calls get a toast. */
  private lastCalls: { roomCode: string; calls: CallRecord[]; meAway: boolean } | null = null;
  /** Last state the sound effect reacted to. */
  private lastSound: SoundSnapshot | null = null;
  private yourTurnSoundTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (!this.offline) this.watchTv();
    inject(DestroyRef).onDestroy(() => {
      this.stopTick();
      if (this.yourTurnSoundTimer) clearTimeout(this.yourTurnSoundTimer);
      // Leaving the room: don't keep reading out a game nobody is looking at.
      this.voice.stop();
    });

    // Turn countdown: restart from each new state (also absorbs clock skew drift).
    effect(() => {
      const endsAt = this.state()?.turnEndsAt ?? null;
      const offset = this.transport.clockOffset();
      const now = Date.now();
      this.now.set(now);
      this.localTurnDeadline.set(endsAt === null ? null : now + turnRemainingMs(endsAt, now, offset, this.turnSeconds() * 1000));
    });

    // Run the 1s tick only while the countdown ring is actually shown.
    effect(() => {
      const visible = this.localTurnDeadline() !== null && this.state()?.status === 'in_progress';
      untracked(() => (visible ? this.startTick() : this.stopTick()));
    });

    // Sound, auto-call toasts and host hand-off react to real state changes
    // only. The first state seen for a room (load, reload, resume) is just recorded.
    effect(() => {
      const state = this.state();
      if (!state) return;
      untracked(() => {
        this.playSoundsFor(state);
        this.announceCalls(state);
        this.announceHost(state);
      });
    });

    // A note from the server about this room (renamed, idle bots sent home).
    effect(() => {
      const notice = this.transport.notice();
      if (!notice) return;
      untracked(() => {
        this.transport.acknowledgeNotice();
        if (notice.roomCode === this.roomCode) {
          this.noticeToast = this.toasts.info('Room update', { icon: 'info', detail: notice.message });
        }
      });
    });

    // The game that just ended earned you badges: one short toast names them (the profile lists them all).
    effect(() => {
      const earned = this.transport.badgesEarned();
      if (!earned) return;
      untracked(() => {
        this.transport.acknowledgeBadges();
        if (earned.roomCode !== this.roomCode || !earned.badges.length) return;
        const [first] = earned.badges;
        // No action button: a toast with one stays until dismissed, over the game-over card.
        if (earned.badges.length === 1) {
          this.toasts.success(`${first.icon} New badge: ${first.name}`, { icon: 'trophy', detail: 'Added to your profile.' });
        } else {
          this.toasts.success(`${earned.badges.length} new badges`, {
            icon: 'trophy',
            detail: earned.badges.map((b) => `${b.icon} ${b.name}`).join(' · '),
          });
        }
      });
    });

    // The host ended the game: everyone else gets an info dialog on the arrange screen.
    effect(() => {
      const ended = this.transport.gameEnded();
      if (!ended) return;
      untracked(() => this.announceGameEnded(ended.roomCode, ended.byUserId));
    });
  }

  ngOnInit(): void {
    this.roomCode = (this.route.snapshot.paramMap.get('code') ?? '').toUpperCase();
    this.transport.connect();
    // Presence pings come from SocketService on every screen; this page only has to (re)join its room.
    const haveState = this.transport.state()?.roomCode === this.roomCode;
    this.transport.enterRoom(this.roomCode);
    if (!haveState) {
      this.transport.joinParty(this.roomCode).then((ack) => {
        if (!ack.ok) {
          // Shown by the lobby: this page is about to go away.
          this.flash.set(ack.error ?? 'Could not join that room.');
          // A hotspot guest with no link (after a reload, say) pairs with the host again; its seat waits.
          this.router.navigate([this.lan?.role === 'guest' ? this.lan.pairUrl : this.home]);
        }
      });
    }
  }

  private startTick(): void {
    if (this.tick) return;
    this.tick = setInterval(() => this.now.set(Date.now()), 1000);
  }

  private stopTick(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  /**
   * Runs one server action with the shared busy flag: ignores the tap while
   * another action is pending (no double-submits), and always clears the
   * flag. SocketService resolves timeouts to a failed ack, and `finally`
   * covers anything else.
   */
  private async withBusy(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
    } finally {
      this.busy.set(false);
    }
  }

  private playSoundsFor(state: PublicPartyState): void {
    const myId = this.meId();
    const me = state.players.find((p) => p.userId === myId);
    const next: SoundSnapshot = {
      roomCode: state.roomCode,
      status: state.status,
      calledCount: state.calledNumbers.length,
      turnUserId: state.status === 'in_progress' ? state.currentTurnUserId : null,
      myLines: me?.linesCompleted ?? 0,
    };
    const prev = this.lastSound;
    this.lastSound = next;
    if (!prev || prev.roomCode !== next.roomCode || !me || me.quit) return;

    // Say the newest call (the winning one too). A burst of several calls at
    // once (auto-calls while away) is read as just the latest.
    const latest = state.calledNumbers.at(-1);
    if (prev.status === 'in_progress' && next.calledCount > prev.calledCount && latest !== undefined) {
      this.voice.sayNumber(latest);
    }

    if (prev.status === 'in_progress' && next.status === 'finished') {
      if (myId !== null && state.winnerUserIds.includes(myId)) this.sound.win();
      else this.sound.lose();
      return;
    }
    if (next.status !== 'in_progress') return;

    if (prev.status === 'in_progress' && next.myLines > prev.myLines) {
      this.sound.lineCompleted();
    } else if (prev.status === 'in_progress' && next.calledCount > prev.calledCount) {
      this.sound.numberCalled();
    }
    if (next.turnUserId === myId && prev.turnUserId !== myId) {
      // Let the call/line sound finish first so the two don't blur together.
      if (this.yourTurnSoundTimer) clearTimeout(this.yourTurnSoundTimer);
      this.yourTurnSoundTimer = setTimeout(() => {
        this.yourTurnSoundTimer = null;
        // Only when the game is on screen: a chime from a background tab is noise (push alerts cover that).
        if (this.browser.document.visibilityState !== 'hidden') this.sound.yourTurn();
      }, 300);
    }
  }

  /** "Auto-called 16 for Theo", "We called 9 for you", or "Welcome back" after time away. */
  private announceCalls(state: PublicPartyState): void {
    const myId = this.meId();
    const me = state.players.find((p) => p.userId === myId);
    const prev = this.lastCalls;
    this.lastCalls = {
      roomCode: state.roomCode,
      calls: state.calls,
      meAway: !this.transport.connected() || (!!me && presenceOf(me) !== 'connected'),
    };
    if (!prev || prev.roomCode !== state.roomCode || state.status !== 'in_progress' || !me || me.quit) return;
    const fresh = newCalls(prev.calls, state.calls).filter((c) => c.auto);
    if (!fresh.length) return;

    const mine = fresh.filter((c) => c.byUserId === myId);
    if (mine.length && (prev.meAway || mine.length > 1)) {
      this.toasts.success('Welcome back', {
        icon: 'check',
        detail: `While you were away we called ${andList(mine.map((c) => String(c.number)))} for you.`,
      });
      return;
    }
    if (mine.length) {
      this.toasts.warn(`We called ${mine[0].number} for you`, { icon: 'bolt', detail: `Your ${this.turnSeconds()} seconds ran out.` });
      return;
    }
    // Others: live single calls only; a burst after our own reconnect is old news.
    if (fresh.length !== 1) return;
    const call = fresh[0];
    const player = state.players.find((p) => p.userId === call.byUserId);
    if (!player) return;
    const detail =
      presenceOf(player) === 'away'
        ? `${player.displayName} is away. Their turn was called for them.`
        : `${player.displayName}'s ${this.turnSeconds()} seconds ran out.`;
    this.toasts.warn(`Auto-called ${call.number} for ${player.displayName}`, { icon: 'bolt', detail });
  }

  private announceHost(state: PublicPartyState): void {
    const prev = this.lastHost;
    this.lastHost = { roomCode: state.roomCode, adminUserId: state.adminUserId, players: state.players };
    if (!prev || prev.roomCode !== state.roomCode || prev.adminUserId === state.adminUserId) return;
    if (state.hostLeft) {
      // The host who left knows why; everyone else hears it.
      if (prev.adminUserId === this.meId()) return;
      const name = prev.players.find((p) => p.userId === prev.adminUserId)?.displayName ?? 'The host';
      const detail =
        state.status === 'in_progress'
          ? 'Nobody else can host, so the game plays on to the end. There is no next round in this room.'
          : 'Nobody else can host, so there is no next round in this room.';
      this.toasts.info(`${name} left the game`, { icon: 'info', detail });
      return;
    }
    const oldHost = state.players.find((p) => p.userId === prev.adminUserId);
    const oldName = oldHost?.displayName ?? prev.players.find((p) => p.userId === prev.adminUserId)?.displayName ?? 'The host';
    const can =
      state.status === 'in_progress'
        ? 'You can end the game or remove players.'
        : state.status === 'setup'
          ? 'You start the game when everyone is ready.'
          : 'You can start the next round.';
    if (oldHost && !oldHost.quit && presenceOf(oldHost) === 'connected') {
      // Handed over on purpose ("Make host"): the server's notice already told
      // the room. The new host gets one toast that also says what they can do.
      if (state.adminUserId !== this.meId()) return;
      if (this.noticeToast !== null) this.toasts.dismiss(this.noticeToast);
      this.toasts.info("You're the host now", { icon: 'crown', detail: `${oldName} made you the host. ${can}` });
      return;
    }
    const why = !oldHost
      ? `${oldName} left the room.`
      : oldHost.quit
        ? `${oldName} quit the game.`
        : presenceOf(oldHost) === 'away'
          ? `${oldName} went away.`
          : `${oldName} lost connection.`;
    if (state.adminUserId === this.meId()) {
      this.toasts.info("You're the host now", { icon: 'crown', detail: `${why} ${can}` });
    } else {
      const newHost = state.players.find((p) => p.userId === state.adminUserId);
      this.toasts.info(`${newHost?.displayName ?? 'Someone else'} is the host now`, { icon: 'crown', detail: why });
    }
  }

  private announceGameEnded(roomCode: string, byUserId: string): void {
    this.transport.acknowledgeGameEnded();
    if (roomCode !== this.roomCode) return;
    // The host chose this; a short note is enough for them.
    if (byUserId === this.meId()) {
      this.toasts.info('Game ended', { icon: 'stop', detail: 'No winner this time. Arrange a new board to play again.' });
      return;
    }
    const name = this.state()?.players.find((p) => p.userId === byUserId)?.displayName ?? 'The host';
    void this.dialogs.confirm({
      title: `${name} ended the game`,
      body: 'No winner this time. Boards were cleared, so arrange a new one and tap Ready.',
      confirmLabel: 'Arrange my board',
      cancelLabel: null,
      icon: 'info',
      quiet: true,
    });
  }

  private showError(message: string): void {
    this.toasts.error(message);
  }

  submitReady(layout: (number | null)[]): Promise<void> {
    return this.withBusy(async () => {
      const setAck = await this.transport.setBoard(this.roomCode, layout);
      if (!setAck.ok) {
        this.showError(setAck.error ?? 'Could not save your board.');
        return;
      }
      const readyAck = await this.transport.setReady(this.roomCode);
      if (!readyAck.ok) this.showError(readyAck.error ?? 'Could not mark ready.');
    });
  }

  startGame(): Promise<void> {
    if (!this.canStart()) return Promise.resolve();
    return this.withBusy(async () => {
      const ack = await this.transport.startGame(this.roomCode);
      if (!ack.ok) this.showError(ack.error ?? 'Could not start the game.');
    });
  }

  callNumber(n: number): Promise<void> {
    if (!this.isMyTurn() || this.hasQuit() || this.frozen()) return Promise.resolve();
    return this.withBusy(async () => {
      this.pendingNumber.set(n);
      try {
        const ack = await this.transport.callNumber(this.roomCode, n);
        if (!ack.ok) this.showError(ack.error ?? 'Could not call that number.');
      } finally {
        this.pendingNumber.set(null);
      }
    });
  }

  /**
   * Tapping an open cell on your own board calls that number. A tap that
   * just closed a dialog, the menu or a toast can arrive again here as a
   * ghost click, so those are dropped.
   */
  onCell(cell: GameCell, event?: MouseEvent): void {
    if (this.godOn()) {
      if (this.frozen() || this.closeGuard.isGhostClick(event)) return;
      this.godBridge.tap?.(cell.index);
      return;
    }
    if (cell.kind !== 'open') return;
    if (this.closeGuard.isGhostClick(event)) return;
    void this.callNumber(cell.number);
  }

  /**
   * Leaves to the home screen without leaving the party: the lobby offers a
   * way back. A guest has no lobby: they leave the finished room instead, and
   * their guest pass ends (the app sends them to the room's join screen).
   */
  backToLobby(): void {
    if (this.isGuest()) {
      void this.withBusy(async () => {
        await this.transport.leaveParty(this.roomCode);
        this.router.navigate([this.home]);
      });
      return;
    }
    this.router.navigate([this.home]);
  }

  /** Resets this same room back to setup so everyone can play another round. */
  playAgain(): Promise<void> {
    return this.withBusy(async () => {
      const ack = await this.transport.restartGame(this.roomCode);
      if (!ack.ok) this.showError(ack.error ?? 'Could not start a new game.');
    });
  }

  /** Starts another (unranked) go at today's daily in a fresh room. */
  practiceDaily(): Promise<void> {
    return this.withBusy(async () => {
      const ack = await this.transport.startDaily();
      const code = ack['roomCode'];
      if (!ack.ok || typeof code !== 'string') {
        this.showError(ack.error ?? "Couldn't start the daily.");
        return;
      }
      // Same route, new room: pass through the lobby so this page loads afresh.
      await this.router.navigateByUrl('/lobby', { skipLocationChange: true });
      await this.router.navigate(['/room', code]);
    });
  }

  /** Hotspot game: the host adds (or re-adds) phones, a guest scans the host again. */
  openLanPairing(): void {
    if (this.lan) void this.router.navigateByUrl(this.lan.pairUrl);
  }

  openInvite(): void {
    if (this.lanHost()) return this.openLanPairing();
    if (this.state()?.daily) return;
    this.invite.openDialog(this.dialogs, this.roomCode);
  }

  openTv(): void {
    openTvPairDialog(this.dialogs, this.roomCode);
  }

  /** TV count for the host's chip, and a TV code from a scanned pair link (`/tv/pair/CODE`). */
  private watchTv(): void {
    let asked: string | null = null;
    effect(() => {
      const s = this.state();
      const host = this.isHost();
      const code = this.tvHost.pendingCode();
      if (!s || s.roomCode !== this.roomCode) return;
      untracked(() => {
        if (host && asked !== s.roomCode) {
          asked = s.roomCode;
          void this.tvHost.refresh(s.roomCode);
        }
        if (!code) return;
        this.tvHost.pendingCode.set(null);
        if (!host) {
          this.toasts.warn('Only the host can show the room on a TV', { icon: 'devices' });
          return;
        }
        void this.tvHost.pair(s.roomCode, code).then((ack) => {
          if (ack.ok) this.toasts.success('Showing on TV', { icon: 'devices' });
          else this.toasts.warn("Couldn't show the room on the TV", { icon: 'devices', detail: ack.error });
        });
      });
    });
  }

  openCalls(): void {
    const data: CallsDialogData = { state: this.state, meId: this.meId(), summary: this.settingsSummary };
    this.dialogs.open(CallsDialogComponent, { data });
  }

  /** Players dialog: from the pill, the strip, and the host's "Remove a player". */
  openPlayers(): void {
    const data: PlayersDialogData = {
      state: this.state,
      meId: this.meId(),
      isHost: this.isHost,
      kick: (userId) => {
        this.dialogs.closeAll();
        void this.confirmKick(userId);
      },
      makeHost: (userId) => {
        this.dialogs.closeAll();
        void this.confirmMakeHost(userId);
      },
      moveTeam: (move) => void this.moveTeam(move),
    };
    this.dialogs.open(PlayersDialogComponent, { data });
  }

  /** Teams mode: my teammates' boards, live while the dialog is open. */
  openTeamBoards(): void {
    const data: TeamBoardsData = { state: this.state, meId: this.meId() };
    this.dialogs.open(TeamBoardsComponent, { data });
  }

  /** Host in setup, teams mode: move a player to the other team. The server pushes the new teams to everyone. */
  moveTeam(move: { userId: string; team: TeamId }): Promise<void> {
    return this.withBusy(async () => {
      const ack = await this.transport.emitWithAck('party:settings', { roomCode: this.roomCode, teamMove: move });
      if (!ack.ok) this.showError(ack.error ?? 'Could not move that player.');
    });
  }

  /** Host: the room menu's "Make someone else host…": pick who, then confirm. */
  openHostPicker(): void {
    const data: HostPickerData = {
      state: this.state,
      meId: this.meId(),
      pick: (userId) => {
        this.dialogs.closeAll();
        void this.confirmMakeHost(userId);
      },
    };
    this.dialogs.open(HostPickerDialogComponent, { data });
  }

  /**
   * Host only: hands the host role to another account player who is here.
   * Works in setup, mid-game and on the results screen; the old host stays as
   * a player. The server checks the same rules and tells the room.
   */
  async confirmMakeHost(userId: string): Promise<void> {
    const player = this.state()?.players.find((p) => p.userId === userId);
    if (!player || !this.isHost()) return;
    const block = hostBlock(player);
    if (block) {
      this.showError(`${player.displayName} can't be the host: ${block.toLowerCase()}.`);
      return;
    }
    const name = player.displayName;
    const ok = await this.dialogs.confirm({
      title: `Make ${name} the host?`,
      body: "You'll stay in the room as a player.",
      confirmLabel: `Make ${name} host`,
      icon: 'crown',
      confirmIcon: 'crown',
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const ack = await this.transport.emitWithAck('party:transferHost', { roomCode: this.roomCode, userId });
      if (!ack.ok) this.showError(ack.error ?? 'Could not change the host.');
    });
  }

  /**
   * Host only: ends any game in progress with no winner (nothing saved) and
   * removes the room. Everyone else is sent out with a note; the code can't
   * be joined again.
   */
  async confirmCloseParty(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Close the party for everyone?',
      body: 'This ends the game and the room.',
      confirmLabel: 'Close party',
      cancelLabel: 'Keep it open',
      icon: 'x',
      confirmIcon: 'x',
      destructive: true,
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const code = this.roomCode;
      const ack = await this.transport.emitWithAck('party:close', { roomCode: code });
      if (!ack.ok) {
        this.showError(ack.error ?? 'Could not close the party.');
        return;
      }
      this.transport.leaveRoomLocally(code);
      this.toasts.info('You closed the party', { icon: 'x', detail: `Room ${code} is gone for everyone.` });
      this.router.navigate([this.home]);
    });
  }

  /** Leaves before the game starts: no loss recorded. */
  async confirmLeave(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Leave room ${this.roomCode}?`,
      body: this.lanHost()
        ? 'This phone runs the game, so the room closes on every phone.'
        : this.isHost()
        ? "You'll be removed from this party. Someone else will take over as host."
        : "You'll be removed from this party.",
      confirmLabel: 'Leave party',
      cancelLabel: 'Stay',
      icon: 'door',
      confirmIcon: 'door',
      destructive: true,
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const ack = await this.transport.leaveParty(this.roomCode);
      if (!ack.ok) {
        this.showError(ack.error ?? 'Could not leave the party.');
        return;
      }
      this.router.navigate([this.home]);
    });
  }

  /** Quitting counts as a loss and drops you out of the turn order; the game goes on without you. */
  async confirmQuit(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Quit this game?',
      body: "You'll count as having lost. Everyone else keeps playing without you. (Locking your phone doesn't do this: you just show as Away.)",
      confirmLabel: 'Quit game',
      cancelLabel: 'Keep playing',
      icon: 'door',
      confirmIcon: 'door',
      destructive: true,
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const ack = await this.transport.quitGame(this.roomCode);
      if (!ack.ok) {
        this.showError(ack.error ?? 'Could not quit the game.');
        return;
      }
      this.router.navigate([this.home]);
    });
  }

  /**
   * Host only, never on themselves. Before the game it drops the player from
   * the party; during a game it counts as that player quitting.
   */
  async confirmKick(userId: string): Promise<void> {
    const s = this.state();
    const player = s?.players.find((p) => p.userId === userId);
    if (!s || !player) return;
    const name = player.displayName;
    const inGame = s.status === 'in_progress';
    // A bot in setup has nothing to lose: no confirm. Add it back any time.
    const ok = (player.bot && !inGame) || await this.dialogs.confirm({
      title: inGame ? `Remove ${name} from this game?` : `Remove ${name}?`,
      body: inGame
        ? `${name} counts as having lost this game. Everyone else keeps playing.`
        : `${name} goes back to the lobby and leaves this party.`,
      confirmLabel: `Remove ${name}`,
      icon: 'user-x',
      confirmIcon: 'user-x',
      destructive: true,
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const ack = await this.transport.kickPlayer(this.roomCode, userId);
      if (!ack.ok) this.showError(ack.error ?? 'Could not remove that player.');
    });
  }

  /** Host only, in setup: pick a level and seat a practice bot. Remove it with the kick button. */
  async addBot(): Promise<void> {
    const { pickBotLevel } = await import('../../components/bot-level/bot-level-dialog.component');
    const level = await pickBotLevel(this.dialogs, {
      heading: 'Add a bot',
      body: 'A bot takes a seat and plays like anyone else, from what everyone can see. Games with a bot are practice: nothing is saved.',
      confirmLabel: 'Add bot',
    });
    if (!level) return;
    await this.withBusy(async () => {
      const ack = await this.transport.addBot(this.roomCode, level);
      if (!ack.ok) this.showError(ack.error ?? 'Could not add a bot.');
    });
  }

  /** Host only: back to room setup with no winner and nothing saved. */
  async confirmEndGame(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'End the game for everyone?',
      body: "No one wins and this game isn't saved. Boards are cleared and everyone goes back to room setup. Players who are offline or away leave the room.",
      confirmLabel: 'End game',
      cancelLabel: 'Keep playing',
      icon: 'stop',
      confirmIcon: 'stop',
      destructive: true,
    });
    if (!ok) return;
    await this.withBusy(async () => {
      const ack = await this.transport.endGame(this.roomCode);
      if (!ack.ok) this.showError(ack.error ?? 'Could not end the game.');
    });
  }

  /** Un-readies this player so they can rearrange their board. */
  async confirmUnready(): Promise<void> {
    // A running countdown stops first, as going back would: the game must not start under the sheet.
    // "Stay ready" then readies again, which starts a fresh countdown.
    const stoppedCountdown = !!this.state()?.autoStartAt;
    if (stoppedCountdown) {
      const ack = await this.transport.setNotReady(this.roomCode);
      if (!ack.ok) return this.showError(ack.error ?? 'Could not go back to rearranging.');
    }
    const ok = await this.dialogs.confirm({
      title: 'Go back and rearrange?',
      body: "You'll be marked not ready and can reshuffle your board.",
      confirmLabel: 'Go back',
      cancelLabel: 'Stay ready',
      icon: 'shuffle',
    });
    if (!ok) {
      if (stoppedCountdown && this.state()?.status === 'setup') {
        const ack = await this.transport.setReady(this.roomCode);
        if (!ack.ok) this.showError(ack.error ?? 'Could not mark ready.');
      }
      return;
    }
    if (stoppedCountdown) return;
    await this.withBusy(async () => {
      const ack = await this.transport.setNotReady(this.roomCode);
      if (!ack.ok) this.showError(ack.error ?? 'Could not go back to rearranging.');
    });
  }
}
