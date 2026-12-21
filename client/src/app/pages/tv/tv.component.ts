import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewEncapsulation,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ConfettiService } from '../../core/confetti.service';
import { buildJoinLink } from '../../core/invite';
import { REACTIONS } from '../../core/reactions';
import { SoundService } from '../../core/sound.service';
import { TvPlayer, TvState, formatTvCode, oneLineAway, tvLinesToWin, tvPairLink } from '../../core/tv';
import { boardSizeOf, isSpeed, lettersFor, turnSecondsOf } from '../../core/game-rules';
import { TEAM_IDS, TeamId } from '../../core/models';
import { teamName, teamTag } from '../../core/teams';
import { WakeLockService } from '../../core/wake-lock.service';
import { InviteActions, QrSvg } from '../../components/room-invite/room-invite.component';
import { AvatarComponent } from '../../ui/avatar.component';
import { I18nService } from '../../i18n/i18n.service';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { TPipe } from '../../i18n/t.pipe';
import { joinNamesIn } from '../../i18n/translate';
import { MessageKey } from '../../i18n/messages';
import { TvSocketService } from './tv-socket.service';
import { patternNameKey, patternOf } from '../../core/patterns';

const NUMBERS: Record<number, readonly number[]> = {};
/** 1 to 25 on a 5x5 board, 1 to 36 on 6x6. */
function numbersFor(size: number): readonly number[] {
  return (NUMBERS[size] ??= Array.from({ length: size * size }, (_, i) => i + 1));
}
/** Circumference of the timer ring (r = 45). */
const RING = 2 * Math.PI * 45;

interface SeatRow {
  player: TvPlayer;
  seat: number;
  isTurn: boolean;
  isWinner: boolean;
  oneAway: boolean;
  isHost: boolean;
  /** Blind mode, game still running: nobody's count reaches the TV. */
  hidden: boolean;
  lit: boolean[];
  team: TeamId | null;
}

const END_MESSAGES: Record<string, MessageKey> = {
  unpaired: 'tv.endUnpaired',
  closed: 'tv.endClosed',
  expired: 'tv.endExpired',
};

/**
 * `/tv`: a big screen (smart TV browser, a laptop on HDMI, a cast tab) that
 * follows one room, read only. No account: it shows a pairing code until the
 * host scans it from "Show on TV", then the room live. 10-foot layout sized
 * in viewport units, for 1920×1080 and 1280×720 landscape.
 */
@Component({
  selector: 'app-tv',
  imports: [TPipe, LangSwitchComponent, AvatarComponent],
  providers: [TvSocketService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <main class="tv" [class.tv--paired]="!!tv.state()">
      <header class="tv-top">
        <span class="tv-brand">Bingo<span class="tv-brand__dot" aria-hidden="true"></span>TV</span>
        @if (tv.state(); as s) {
          <span class="tv-room js-tv-room">{{ 'gj.room' | t }} <b>{{ s.roomCode }}</b></span>
        }
        <span class="tv-top__end">
          @if (!tv.connected()) { <span class="tv-pill tv-pill--warn" role="status">{{ 'tv.reconnecting' | t }}</span> }
          <app-lang-switch />
          <button type="button" class="tv-sound js-tv-sound" (click)="toggleSound()" [attr.aria-pressed]="soundOn()">
            {{ (soundOn() ? 'tv.soundOn' : 'tv.soundOff') | t }}
          </button>
        </span>
      </header>

      @if (tv.state(); as s) {
        @switch (s.status) {
          @case ('setup') {
            <section class="tv-setup js-tv-setup">
              <div class="tv-join">
                <p class="tv-eyebrow">{{ 'tv.join' | t }}</p>
                @if (joinQr(); as q) {
                  <div class="tv-qr tv-qr--join js-tv-join-qr" [attr.data-qr-text]="joinLink()">
                    <svg [attr.viewBox]="q.viewBox" role="img" [attr.aria-label]="'tv.qrJoin' | t" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg>
                  </div>
                }
                <p class="tv-join__code">{{ s.roomCode }}</p>
                <p class="tv-join__how">{{ 'tv.joinHow' | t }}</p>
              </div>
              <div class="tv-lobby">
                <p class="tv-eyebrow">{{ 'tv.players' | t: { n: seated().length, max: s.maxPlayers } }}</p>
                <ul class="tv-lobby__list">
                  @for (r of rows(); track r.player.userId) {
                    <li class="tv-lobby__p" [class.is-ready]="r.player.ready">
                      <app-avatar size="lg" [name]="r.player.displayName" [seat]="r.seat" [away]="!r.player.connected" />
                      <span class="tv-lobby__name">{{ r.player.displayName }}@if (r.isHost) { <span class="tv-tag">{{ 'pl.host' | t }}</span> }@if (r.team) { <span class="tv-tag tv-tag--team js-tv-team" [attr.data-team]="r.team">{{ teamLabel(r.team) }}</span> }</span>
                      <span class="tv-lobby__state">{{ (r.player.ready ? 'tv.ready' : 'tv.arranging') | t }}</span>
                    </li>
                  }
                </ul>
                <p class="tv-lobby__status js-tv-setup-status" role="status">
                  @if (autoStartIn(); as secs) {
                    {{ 'tv.startingIn' | t }} <b class="tv-count">{{ secs }}</b>
                  } @else if (s.autoStartHeld) {
                    {{ 'tv.hold' | t }}
                  } @else if (allReady()) {
                    {{ 'tv.allReady' | t }}
                  } @else {
                    {{ 'tv.waitReady' | t }}
                  }
                </p>
              </div>
            </section>
          }
          @default {
            <section class="tv-game js-tv-game">
              <div class="tv-call">
                <p class="tv-eyebrow">{{ (last() ? 'tv.lastCall' : 'tv.firstCall') | t }}</p>
                <div class="tv-call__stage" aria-live="polite">
                  @for (n of lastList(); track n) {
                    <span class="tv-call__num js-tv-last" [attr.data-number]="n">{{ n }}</span>
                  }
                </div>
                @if (lastBy(); as by) { <p class="tv-call__by">{{ by }}</p> }
                <p class="tv-call__count">{{ 'tv.called' | t: { n: s.calledNumbers.length, max: numbers().length } }}</p>
                @if (s.settings.blind && s.status === 'in_progress') { <p class="tv-call__count js-tv-blind">{{ 'tv.blind' | t }}</p> }
                @if (patternKey(); as pk) { <p class="tv-call__count js-tv-pattern">{{ 'pat.wonWith' | t: { name: (pk | t) } }}</p> }
                @if (s.status === 'in_progress' && turnRow(); as t) {
                  <div class="tv-turn js-tv-turn" [class.is-speed]="speed()" [class.is-last]="speed() && turnLeft() > 0 && turnLeft() <= 3">
                    <svg class="tv-ring" viewBox="0 0 100 100" aria-hidden="true">
                      <circle class="tv-ring__track" cx="50" cy="50" r="45" />
                      <circle class="tv-ring__left" [class.is-low]="turnLeft() <= (speed() ? 3 : 5)" cx="50" cy="50" r="45"
                              [attr.stroke-dasharray]="ring" [attr.stroke-dashoffset]="ringOffset()" />
                      <text x="50" y="50" class="tv-ring__secs">{{ turnLeft() }}</text>
                    </svg>
                    <app-avatar size="lg" [name]="t.player.displayName" [seat]="t.seat" [turn]="true" />
                    <span class="tv-turn__who"><span>{{ 'tv.upNow' | t }}@if (speed()) { <span class="tv-tag js-tv-speed">⚡ {{ 'tv.speed' | t }}</span> }</span><b>{{ t.player.displayName }}</b></span>
                  </div>
                }
              </div>

              <div class="tv-grid js-tv-grid" [class.tv-grid--6]="size() === 6" role="list" [attr.aria-label]="'tv.calledNumbers' | t">
                @for (n of numbers(); track n) {
                  <span role="listitem" class="tv-cell" [class.is-called]="called().has(n)" [class.is-last]="n === last()"
                        [attr.aria-label]="called().has(n) ? ('tv.numCalled' | t: { n }) : n">{{ n }}</span>
                }
              </div>

              <ul class="tv-players js-tv-players" [attr.aria-label]="'tv.playersLabel' | t">
                @for (r of rows(); track r.player.userId) {
                  <li class="tv-p" [class.is-turn]="r.isTurn" [class.is-away]="r.player.quit || r.player.away"
                      [class.is-near]="r.oneAway" [class.is-win]="r.isWinner" [attr.data-team]="r.team">
                    <app-avatar [name]="r.player.displayName" [seat]="r.seat" [turn]="r.isTurn" [away]="r.player.quit || r.player.away" />
                    <span class="tv-p__name">{{ r.player.displayName }}
                      @if (r.oneAway) { <span class="tv-tag tv-tag--near js-tv-near">{{ 'tv.oneAway' | t }}</span> }
                      @else if (r.player.quit) { <span class="tv-tag">{{ 'tv.left' | t }}</span> }
                      @else if (r.team) { <span class="tv-tag tv-tag--team js-tv-team" [attr.data-team]="r.team">{{ teamLabel(r.team) }}</span> }
                    </span>
                    <span class="tv-p__lines" [class.tv-p__lines--hidden]="r.hidden" [class.js-tv-lines-hidden]="r.hidden"
                          [attr.aria-label]="r.hidden ? ('tv.linesHidden' | t) : ((patternKey() ? 'pat.cellsOf' : 'pl.linesOf') | t: { n: r.player.linesCompleted, max: goal() })">
                      @for (l of letters(); track $index) { <span class="tv-l" [class.is-lit]="r.lit[$index]">{{ l }}</span> }
                    </span>
                  </li>
                }
              </ul>
            </section>

            @if (s.status === 'finished') {
              <section class="tv-win js-tv-win" role="status">
                <canvas #confetti class="tv-win__confetti" aria-hidden="true"></canvas>
                <p class="tv-win__stamp">BINGO!</p>
                <p class="tv-eyebrow js-tv-win-title" [attr.data-team]="winTeams().length === 1 ? winTeams()[0] : null">{{ winTitle() }}</p>
                <div class="tv-win__list">
                  @for (w of winners(); track w.player.userId) {
                    <div class="tv-win__who js-tv-winner">
                      <app-avatar size="lg" [name]="w.player.displayName" [seat]="w.seat" />
                      <span>{{ w.player.displayName }}</span>
                    </div>
                  }
                </div>
                <p class="tv-win__sub js-tv-win-sub">{{ winSub() }}</p>
              </section>
            }
          }
        }
      } @else {
        <section class="tv-pair js-tv-pair">
          <div class="tv-pair__how">
            <h1 class="tv-pair__title">{{ 'tv.pairTitle' | t }}</h1>
            @if (endMessage(); as m) { <p class="tv-pill tv-pill--info js-tv-ended" role="status">{{ m | t }}</p> }
            @if (tv.busy()) { <p class="tv-pill tv-pill--warn" role="status">{{ 'tv.busy' | t }}</p> }
            <ol class="tv-steps">
              <li>{{ 'tv.step1' | t }}</li>
              <li>{{ 'tv.step2a' | t }} <b>{{ 'tvp.title' | t }}</b></li>
              <li>{{ 'tv.step3' | t }}</li>
            </ol>
          </div>
          <div class="tv-pair__code">
            @if (tv.code(); as code) {
              @if (pairQr(); as q) {
                <div class="tv-qr js-tv-pair-qr" [attr.data-qr-text]="pairLink()">
                  <svg [attr.viewBox]="q.viewBox" role="img" [attr.aria-label]="'tv.qrPair' | t" shape-rendering="crispEdges"><path [attr.d]="q.path" /></svg>
                </div>
              }
              <p class="tv-code js-tv-code" [attr.data-code]="code">{{ format(code) }}</p>
            } @else {
              <p class="tv-pair__wait" role="status">{{ 'tv.connecting' | t }}</p>
            }
          </div>
        </section>
      }

      <div class="tv-rx" aria-hidden="true">
        @for (r of tv.reactions(); track r.id) {
          <span class="tv-rx__one js-tv-reaction" [style.left.%]="8 + ((r.id * 37) % 84)">
            <span class="tv-rx__glyph">{{ glyph(r.emoji) }}</span><span class="tv-rx__name">{{ r.displayName }}</span>
          </span>
        }
      </div>
    </main>
  `,
  styles: `
    app-tv{display:block}
    .tv{--u:min(1vw,1.778vh);position:fixed;inset:0;overflow:hidden;background:var(--bg);color:var(--ink);font-family:var(--font-body);
      display:grid;grid-template-rows:auto 1fr;font-size:calc(var(--u)*1.6);
      background-image:radial-gradient(circle at 20% 0%,color-mix(in srgb,var(--red) 16%,transparent),transparent 45%),radial-gradient(circle at 100% 100%,color-mix(in srgb,var(--mus) 12%,transparent),transparent 40%)}
    .tv-top{display:flex;align-items:center;gap:calc(var(--u)*2);padding:calc(var(--u)*1.4) calc(var(--u)*2.4)}
    .tv-brand{font-family:var(--font-display);font-weight:800;font-size:calc(var(--u)*2.4);letter-spacing:.02em;display:flex;align-items:center;gap:calc(var(--u)*.6)}
    .tv-brand__dot{width:calc(var(--u)*.8);height:calc(var(--u)*.8);border-radius:50%;background:var(--red)}
    .tv-room{font-size:calc(var(--u)*1.8);color:var(--ink-2)}.tv-room b{color:var(--ink);letter-spacing:.12em;font-family:var(--font-display)}
    .tv-top__end{margin-left:auto;display:flex;gap:calc(var(--u)*1.2);align-items:center}
    .tv-sound{font:inherit;font-size:calc(var(--u)*1.4);font-weight:700;padding:calc(var(--u)*.6) calc(var(--u)*1.4);border-radius:var(--r-pill);
      border:2px solid var(--line);background:var(--paper);color:var(--ink);cursor:pointer}
    .tv-sound:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
    .tv-pill{display:inline-block;margin:0;padding:calc(var(--u)*.5) calc(var(--u)*1.2);border-radius:var(--r-pill);font-weight:700;font-size:calc(var(--u)*1.4)}
    .tv-pill--warn{background:var(--warn-bg);color:var(--warn-fg)}.tv-pill--info{background:var(--inset);color:var(--ink);border:2px solid var(--line)}
    .tv-eyebrow{margin:0;text-transform:uppercase;letter-spacing:.16em;font-weight:800;font-size:calc(var(--u)*1.3);color:var(--ink-2)}
    .tv-tag{display:inline-block;margin-left:calc(var(--u)*.6);padding:0 calc(var(--u)*.6);border-radius:var(--r-pill);background:var(--inset);
      color:var(--ink-2);font-size:calc(var(--u)*1.1);font-weight:800;text-transform:uppercase;letter-spacing:.08em;vertical-align:middle}
    .tv-tag--near{background:var(--mus);color:var(--on-mus)}
    .tv-tag--team{background:var(--team-red);color:#fff}.tv-tag--team[data-team="blue"]{background:var(--team-blue)}
    .tv-p[data-team]{border-left:calc(var(--u)*.6) solid var(--team-red)}.tv-p[data-team="blue"]{border-left-color:var(--team-blue)}
    .tv-eyebrow[data-team="red"]{color:var(--team-red)}.tv-eyebrow[data-team="blue"]{color:var(--team-blue)}
    .tv .avatar{--size:calc(var(--u)*3.6);font-size:calc(var(--u)*1.4)}.tv .avatar--lg{--size:calc(var(--u)*5.4);font-size:calc(var(--u)*2.2)}

    /* pairing */
    .tv-pair{display:grid;grid-template-columns:1.1fr 1fr;align-items:center;gap:calc(var(--u)*4);padding:0 calc(var(--u)*6) calc(var(--u)*3)}
    .tv-pair__title{font-family:var(--font-display);font-size:calc(var(--u)*4.6);line-height:1.05;margin:0 0 calc(var(--u)*2)}
    .tv-steps{margin:calc(var(--u)*2) 0 0;padding-left:calc(var(--u)*2.6);font-size:calc(var(--u)*2);line-height:1.6;color:var(--ink-2)}.tv-steps b{color:var(--ink)}
    .tv-pair__code{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*1.6)}
    .tv-qr{background:#fff;padding:calc(var(--u)*1.2);border-radius:var(--r-lg);box-shadow:var(--shadow-pop);width:calc(var(--u)*24);aspect-ratio:1}
    .tv-qr svg{display:block;width:100%;height:100%;fill:#000}
    .tv-code{margin:0;font-family:var(--font-display);font-weight:800;font-size:calc(var(--u)*5.6);letter-spacing:.14em;white-space:nowrap}
    .tv-pair__wait{font-size:calc(var(--u)*2.4);color:var(--ink-2)}

    /* setup */
    .tv-setup{display:grid;grid-template-columns:auto 1fr;gap:calc(var(--u)*5);padding:calc(var(--u)*1) calc(var(--u)*5) calc(var(--u)*3);align-items:center}
    .tv-join{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*1.2)}
    .tv-qr--join{width:calc(var(--u)*22)}
    .tv-join__code{margin:0;font-family:var(--font-display);font-weight:800;font-size:calc(var(--u)*7);letter-spacing:.16em;line-height:1}
    .tv-join__how{margin:0;color:var(--ink-2);font-size:calc(var(--u)*1.5)}
    .tv-lobby{align-self:stretch;display:flex;flex-direction:column;gap:calc(var(--u)*1.4);justify-content:center}
    .tv-lobby__list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:calc(var(--u)*1.2)}
    .tv-lobby__p{display:flex;align-items:center;gap:calc(var(--u)*1.2);padding:calc(var(--u)*1) calc(var(--u)*1.4);border-radius:var(--r-lg);background:var(--paper);border:2px solid var(--line)}
    .tv-lobby__p.is-ready{border-color:var(--green)}
    .tv-lobby__name{font-weight:800;font-size:calc(var(--u)*2);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tv-lobby__state{font-weight:700;font-size:calc(var(--u)*1.4);color:var(--ink-2)}.is-ready .tv-lobby__state{color:var(--green-text)}
    .tv-lobby__status{margin:calc(var(--u)*1) 0 0;font-size:calc(var(--u)*2.4);font-weight:700}
    .tv-count{font-family:var(--font-display);font-size:calc(var(--u)*4.4);color:var(--red-text);display:inline-block;min-width:2ch;text-align:center}

    /* game */
    .tv-game{display:grid;grid-template-columns:calc(var(--u)*28) calc(var(--u)*41) 1fr;gap:calc(var(--u)*1.6);padding:calc(var(--u)*.4) calc(var(--u)*2.2) calc(var(--u)*2);align-items:start;min-height:0}
    .tv-call{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*.6);text-align:center}
    .tv-call__stage{position:relative;height:calc(var(--u)*20);width:100%;display:grid;place-items:center}
    .tv-call__num{font-family:var(--font-display);font-weight:800;font-size:calc(var(--u)*17);line-height:1;color:var(--red-text);
      text-shadow:0 calc(var(--u)*.5) 0 var(--edge)}
    .tv-call__by{margin:0;font-size:calc(var(--u)*1.8);font-weight:700}
    .tv-call__count{margin:0;color:var(--ink-2);font-size:calc(var(--u)*1.5)}
    .tv-turn{margin-top:calc(var(--u)*1.6);display:flex;align-items:center;gap:calc(var(--u)*1.2);padding:calc(var(--u)*1.2) calc(var(--u)*1.6);
      border-radius:var(--r-xl);background:var(--paper);border:2px solid var(--edge);box-shadow:var(--lift-3)}
    .tv-turn.is-last{border-color:var(--red);animation:tv-beat .5s ease-in-out infinite}
    .tv-turn.is-last .tv-ring__secs{fill:var(--red-text)}
    @keyframes tv-beat{50%{transform:scale(1.04)}}
    @media (prefers-reduced-motion:reduce){.tv-turn.is-last{animation:none}}
    .tv-ring{width:calc(var(--u)*7);height:calc(var(--u)*7);flex:none;transform:rotate(-90deg)}
    .tv-ring__track{fill:var(--timer-face);stroke:var(--line);stroke-width:8}
    .tv-ring__left{fill:none;stroke:var(--green);stroke-width:8;stroke-linecap:round;transition:stroke-dashoffset .25s linear}
    .tv-ring__left.is-low{stroke:var(--red)}
    .tv-ring__secs{transform:rotate(90deg);transform-origin:50px 50px;dominant-baseline:central;text-anchor:middle;font-family:var(--font-display);font-weight:800;font-size:34px;fill:var(--timer-ink)}
    .tv-turn__who{font-size:calc(var(--u)*2.2);text-align:left;line-height:1.1}.tv-turn__who b{display:block}.tv-turn__who span{color:var(--ink-2);font-size:.8em}
    .tv-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:calc(var(--u)*1);width:calc(var(--u)*41)}
    .tv-grid--6{grid-template-columns:repeat(6,1fr);gap:calc(var(--u)*.8)}
    .tv-cell{aspect-ratio:1;display:grid;place-items:center;border-radius:var(--r-lg);background:var(--paper);border:2px solid var(--line);
      font-family:var(--font-display);font-weight:800;font-size:calc(var(--u)*3.4);color:var(--ink-2);transition:background var(--dur-3),color var(--dur-3)}
    .tv-grid--6 .tv-cell{font-size:calc(var(--u)*2.8)}
    .tv-cell.is-called{background:var(--ink);color:var(--bg);border-color:var(--edge)}
    .tv-cell.is-last{background:var(--red);color:var(--on-red);box-shadow:0 0 0 calc(var(--u)*.4) var(--mus)}
    .tv-players{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:calc(var(--u)*.8);min-width:0}
    .tv-p{display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto auto;column-gap:calc(var(--u)*1);align-items:center;
      padding:calc(var(--u)*.7) calc(var(--u)*1);border-radius:var(--r-lg);background:var(--paper);border:2px solid var(--line)}
    .tv-p .avatar{grid-row:span 2}
    .tv-p.is-turn{border-color:var(--edge);box-shadow:var(--lift-2)}
    .tv-p.is-near{border-color:var(--mus);background:color-mix(in srgb,var(--mus) 18%,var(--paper))}
    .tv-p.is-win{border-color:var(--green)}.tv-p.is-away{opacity:.6}
    .tv-p__name{font-weight:800;font-size:calc(var(--u)*1.7);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tv-p__lines{display:flex;gap:calc(var(--u)*.4)}
    .tv-l{width:calc(var(--u)*2.2);height:calc(var(--u)*2.2);display:grid;place-items:center;border-radius:var(--r-sm);background:var(--inset);
      color:var(--line);font-weight:900;font-size:calc(var(--u)*1.3)}
    .tv-l.is-lit{background:var(--red);color:var(--on-red)}
    .tv-p__lines--hidden .tv-l{opacity:.4}

    /* win */
    .tv-win{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(var(--u)*1.4);
      background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(6px);z-index:5}
    .tv-win__confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
    .tv-win__stamp{margin:0;font-family:var(--font-display);font-weight:900;font-size:calc(var(--u)*13);line-height:1;color:var(--red-text);
      text-shadow:0 calc(var(--u)*.6) 0 var(--edge);transform:rotate(-4deg)}
    .tv-win__list{display:flex;flex-wrap:wrap;justify-content:center;gap:calc(var(--u)*3)}
    .tv-win__who{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*.8);font-weight:800;font-size:calc(var(--u)*3)}
    .tv-win__who .avatar{--size:calc(var(--u)*9);font-size:calc(var(--u)*3.6)}
    .tv-win__sub{margin:0;color:var(--ink-2);font-size:calc(var(--u)*1.8)}

    /* reactions */
    .tv-rx{position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:6}
    .tv-rx__one{position:absolute;bottom:calc(var(--u)*-6);display:flex;flex-direction:column;align-items:center;opacity:0}
    .tv-rx__glyph{font-size:calc(var(--u)*5.5);line-height:1}
    .tv-rx__name{font-weight:800;font-size:calc(var(--u)*1.3);background:var(--paper);border-radius:var(--r-pill);padding:0 calc(var(--u)*.7)}

    @media (prefers-reduced-motion:no-preference){
      .tv-call__num{animation:tv-call-in .9s var(--ease-stamp) both}
      .tv-call__stage::before{content:"";position:absolute;width:calc(var(--u)*18);aspect-ratio:1;border-radius:50%;border:calc(var(--u)*.5) solid var(--mus);
        opacity:0;animation:tv-ripple 1.1s var(--ease-out) .15s both}
      .tv-p.is-near .tv-tag--near{animation:tv-pulse 1.4s ease-in-out infinite}
      .tv-win__stamp{animation:tv-stamp .8s var(--ease-stamp) both}
      .tv-rx__one{animation:tv-float 3.2s var(--ease-out) forwards}
      .tv-cell.is-last{animation:tv-pop .6s var(--ease-stamp) both}
    }
    @media (prefers-reduced-motion:reduce){.tv-rx__one{opacity:1;bottom:calc(var(--u)*3)}}
    @keyframes tv-call-in{0%{transform:scale(2.6);opacity:0;filter:blur(12px)}60%{opacity:1;filter:blur(0)}100%{transform:scale(1)}}
    @keyframes tv-ripple{0%{transform:scale(.4);opacity:.9}100%{transform:scale(1.5);opacity:0}}
    @keyframes tv-pulse{50%{transform:scale(1.08)}}
    @keyframes tv-stamp{0%{transform:scale(3) rotate(-14deg);opacity:0}100%{transform:scale(1) rotate(-4deg);opacity:1}}
    @keyframes tv-float{0%{transform:translateY(0) scale(.6);opacity:0}12%{opacity:1;transform:translateY(calc(var(--u)*-8)) scale(1)}100%{transform:translateY(calc(var(--u)*-46));opacity:0}}
    @keyframes tv-pop{0%{transform:scale(1.35)}100%{transform:scale(1)}}
  `,
})
export class TvComponent implements OnInit, OnDestroy {
  protected readonly tv = inject(TvSocketService);
  private readonly doc = inject(DOCUMENT);
  private readonly i18n = inject(I18nService);
  private readonly invites = inject(InviteActions);
  private readonly wakeLock = inject(WakeLockService);
  private readonly sound = inject(SoundService);
  private readonly confetti = inject(ConfettiService);
  private readonly confettiCanvas = viewChild<ElementRef<HTMLCanvasElement>>('confetti');

  /** The room's board: 5x5 (B-I-N-G-O, 1 to 25) or 6x6 (B-I-N-G-O-!, 1 to 36). */
  protected readonly size = computed(() => boardSizeOf(this.tv.state()?.settings));
  /** A Speed room: 10 s turns, the clock stands out for its last 3 seconds. */
  protected readonly speed = computed(() => isSpeed(this.tv.state()?.settings));
  protected readonly numbers = computed(() => numbersFor(this.size()));
  protected readonly letters = computed(() => lettersFor(this.size()));
  protected readonly ring = RING;
  protected readonly format = formatTvCode;
  protected readonly soundOn = signal(false);

  /** Ticks while something on screen counts down. */
  private readonly now = signal(Date.now());
  private ticker: ReturnType<typeof setInterval> | null = null;
  private previousTheme: string | null = null;
  private stopConfetti: (() => void) | null = null;

  protected readonly pairQr = signal<QrSvg | null>(null);
  protected readonly joinQr = signal<QrSvg | null>(null);
  protected readonly pairLink = computed(() => {
    const code = this.tv.code();
    return code ? tvPairLink(this.doc.baseURI, code) : '';
  });
  protected readonly joinLink = computed(() => {
    const room = this.tv.state()?.roomCode;
    return room ? buildJoinLink(this.doc.baseURI, room) : '';
  });

  protected readonly endMessage = computed(() => {
    const reason = this.tv.ended();
    return reason ? (END_MESSAGES[reason] ?? null) : null;
  });

  protected readonly seated = computed(() => this.tv.state()?.players ?? []);
  protected readonly called = computed(() => new Set(this.tv.state()?.calledNumbers ?? []));
  protected readonly last = computed(() => this.tv.state()?.calledNumbers.at(-1) ?? null);
  /** The last number as a one-item list, so a new call re-creates it and its entrance plays again. */
  protected readonly lastList = computed(() => {
    const n = this.last();
    return n === null ? [] : [n];
  });
  protected readonly lastBy = computed(() => {
    const s = this.tv.state();
    const call = s?.calls.at(-1);
    if (!s || !call) return null;
    const by = s.players.find((p) => p.userId === call.byUserId)?.displayName ?? this.i18n.t('turn.someone');
    return this.i18n.t(call.auto ? 'tv.autoFor' : 'tv.calledBy', { name: by });
  });

  /** The room's pattern name key, or null in Classic. */
  protected readonly patternKey = computed(() => {
    const p = patternOf(this.tv.state()?.settings);
    return p === 'classic' ? null : patternNameKey(p);
  });
  protected readonly goal = computed(() => {
    const s = this.tv.state();
    return s ? tvLinesToWin(s) : this.letters().length;
  });
  protected readonly rows = computed<SeatRow[]>(() => {
    const s = this.tv.state();
    if (!s) return [];
    const winners = new Set(s.winnerUserIds);
    const toWin = tvLinesToWin(s);
    const letters = this.letters();
    // A pattern's cells light the letters in step (Classic: one letter per line).
    const litOf = (n: number) => (toWin === letters.length ? n : Math.floor((n * letters.length) / toWin));
    return s.players.map((player, seat) => ({
      player,
      seat,
      isTurn: s.status === 'in_progress' && s.currentTurnUserId === player.userId,
      isWinner: winners.has(player.userId),
      oneAway: oneLineAway(s, player),
      isHost: s.adminUserId === player.userId,
      // Null in a Blind game until it ends: every letter stays dark.
      hidden: player.linesCompleted === null,
      lit: letters.map((_, i) => i < litOf(Math.min(player.linesCompleted ?? 0, toWin))),
      team: player.team ?? null,
    }));
  });
  protected teamLabel(team: TeamId): string {
    return teamName(team, this.i18n.lang());
  }
  /** Teams mode: the winning team, or both for a draw. */
  protected readonly winTeams = computed(() => {
    const s = this.tv.state();
    if (s?.teams !== true) return [];
    const winners = this.rows().filter((r) => r.isWinner);
    return TEAM_IDS.filter((t) => winners.some((r) => r.team === t));
  });
  protected readonly winTitle = computed(() => {
    const teams = this.winTeams();
    if (teams.length === 1) return this.i18n.t('tv.teamWins', { team: teamTag(teams[0], this.i18n.lang()) });
    if (teams.length > 1) return this.i18n.t('tv.draw');
    const n = this.winners().length;
    return this.i18n.t(n > 1 ? 'tv.coWinners' : n ? 'tv.winner' : 'tv.gameOver');
  });
  /** "after 21 calls"; in teams also who got BINGO: "Ann got BINGO after 21 calls". */
  protected readonly winSub = computed(() => {
    const s = this.tv.state();
    if (!s) return '';
    const n = s.calledNumbers.length;
    if (!this.winTeams().length) return this.i18n.t('tv.after', { n });
    const ids = s.finisherUserIds ?? s.winnerUserIds;
    const names = s.players.filter((p) => ids.includes(p.userId)).map((p) => p.displayName);
    if (!names.length) return this.i18n.t('tv.otherLeft');
    return this.i18n.t('tv.gotAfter', { names: joinNamesIn(this.i18n.lang(), names), n });
  });
  protected readonly turnRow = computed(() => this.rows().find((r) => r.isTurn) ?? null);
  protected readonly winners = computed(() => this.rows().filter((r) => r.isWinner));
  protected readonly allReady = computed(() => {
    const players = this.seated().filter((p) => !p.quit);
    return players.length >= 2 && players.every((p) => p.ready);
  });

  private serverNow(): number {
    return this.now() + this.tv.clockOffset();
  }

  /** Whole seconds left on the turn clock. */
  protected readonly turnLeft = computed(() => {
    const ends = this.tv.state()?.turnEndsAt;
    return ends ? Math.max(0, Math.ceil((ends - this.serverNow()) / 1000)) : 0;
  });
  protected readonly ringOffset = computed(() => {
    const s = this.tv.state();
    if (!s?.turnEndsAt) return 0;
    const total = turnSecondsOf(s.settings) * 1000;
    const left = Math.max(0, Math.min(total, s.turnEndsAt - this.serverNow()));
    return RING * (1 - left / total);
  });
  protected readonly autoStartIn = computed(() => {
    const s = this.tv.state();
    if (!s?.autoStartAt || s.autoStartHeld) return null;
    const secs = Math.ceil((s.autoStartAt - this.serverNow()) / 1000);
    return secs > 0 ? secs : null;
  });

  constructor() {
    // QR codes: drawn when the code or room changes.
    effect(() => {
      const link = this.pairLink();
      this.pairQr.set(null);
      if (link) void this.invites.qr(link).then((q) => this.pairLink() === link && this.pairQr.set(q));
    });
    effect(() => {
      const link = this.joinLink();
      this.joinQr.set(null);
      if (link) void this.invites.qr(link).then((q) => this.joinLink() === link && this.joinQr.set(q));
    });
    // Sounds, once the TV was unmuted with a click.
    let lastCount = -1;
    let lastStatus: string | null = null;
    effect(() => {
      const s = this.tv.state();
      const count = s?.calledNumbers.length ?? -1;
      const status = s?.status ?? null;
      untracked(() => {
        if (this.soundOn() && s) {
          if (lastCount >= 0 && count > lastCount) this.sound.numberCalled();
          if (lastStatus === 'in_progress' && status === 'finished') this.sound.win();
        }
      });
      lastCount = count;
      lastStatus = status;
    });
    // Confetti over the winners.
    effect(() => {
      const canvas = this.confettiCanvas()?.nativeElement;
      untracked(() => {
        this.stopConfetti?.();
        this.stopConfetti = canvas ? this.confetti.celebrate(canvas, 'big') : null;
      });
    });
  }

  ngOnInit(): void {
    const root = this.doc.documentElement;
    this.previousTheme = root.getAttribute('data-theme');
    root.setAttribute('data-theme', 'dark');
    this.wakeLock.hold(true);
    this.ticker = setInterval(() => this.now.set(Date.now()), 250);
    this.tv.connect();
  }

  ngOnDestroy(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.stopConfetti?.();
    this.wakeLock.hold(false);
    const root = this.doc.documentElement;
    if (this.previousTheme) root.setAttribute('data-theme', this.previousTheme);
    else root.removeAttribute('data-theme');
  }

  protected toggleSound(): void {
    const on = !this.soundOn();
    this.soundOn.set(on);
    if (on) {
      this.sound.setMuted(false);
      this.sound.playerJoined();
    }
  }

  protected glyph(id: string): string {
    return REACTIONS.find((r) => r.id === id)?.glyph ?? '';
  }

  /** For tests. */
  stateForTest(): TvState | null {
    return this.tv.state();
  }
}
