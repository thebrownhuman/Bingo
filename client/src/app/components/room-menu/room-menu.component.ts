import { CdkMenu, CdkMenuGroup, CdkMenuItem, CdkMenuItemCheckbox, CdkMenuItemRadio, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { EFFECTS_LEVELS, EffectsSettingsService } from '../../core/effects-settings.service';
import { HapticsService } from '../../core/haptics.service';
import { PartyStatus } from '../../core/models';
import { PushAlertsService } from '../../core/push-alerts.service';
import { SoundService } from '../../core/sound.service';
import { ThemeService } from '../../core/theme.service';
import { VoiceService } from '../../core/voice.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { IconComponent } from '../../ui/icon.component';
import { MessageKey } from '../../i18n/messages';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { LANGS, LANG_NAMES } from '../../i18n/types';
import { openHowToPlay } from '../how-to-play/how-to-play.component';

/**
 * The room's "⋯" menu (CDK Menu: arrow keys, Esc, focus return). Holds the
 * settings that used to float as buttons (sounds, spoken calls and vibration
 * where the browser can, turn alerts, dark mode), how to play, the leaderboard
 * once a game is over (accounts only), and the room actions for the current phase. The page owns what each
 * action does.
 */
@Component({
  selector: 'app-room-menu',
  imports: [TPipe, CdkMenuTrigger, CdkMenu, CdkMenuGroup, CdkMenuItem, CdkMenuItemCheckbox, CdkMenuItemRadio, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="icon-btn menu-trigger" [attr.aria-label]="'menu.room' | t" [cdkMenuTriggerFor]="menu"
            [cdkMenuPosition]="positions" (cdkMenuClosed)="closeGuard.markClosed()">
      <svg icon="more"></svg>
      @if (tvScreens() > 0) { <span class="menu-tv js-tv-chip" aria-hidden="true">📺</span> }
    </button>
    <ng-template #menu>
      <div class="menu" cdkMenu [attr.aria-label]="'menu.room' | t">
        <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="howTo()">
          <svg icon="help"></svg>{{ 'common.howToPlay' | t }}
        </button>
        @if (phase() === 'finished' && !auth.isGuest && !offline()) {
          <button type="button" class="menu__item js-menu-leaderboard" cdkMenuItem (cdkMenuItemTriggered)="leaderboard()">
            <svg icon="trophy"></svg>{{ 'menu.leaderboard' | t }}
          </button>
        }
        @if (phase() === 'finished' && !auth.isGuest && !offline()) {
          <button type="button" class="menu__item js-menu-profile" cdkMenuItem (cdkMenuItemTriggered)="openProfile()">
            <svg icon="users"></svg>{{ 'menu.profile' | t }}
          </button>
        }
        @if (phase() === 'setup' && canInvite()) {
          <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="invite.emit()">
            <svg icon="qr"></svg>{{ 'room.showQr' | t }}
          </button>
        }
        <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="!sound.muted()"
                (cdkMenuItemTriggered)="sound.toggleMute()">
          <svg icon="sound"></svg>
          <span class="switch"><span>{{ 'menu.sounds' | t }}</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="!sound.muted()" /></span>
        </button>
        <div class="fx" cdkMenuGroup role="group" aria-labelledby="fx-label">
          <p class="fx__l" id="fx-label"><svg icon="bolt"></svg>{{ 'menu.effects' | t }}</p>
          <div class="fx__seg">
            @for (l of fxLevels; track l) {
              <button type="button" class="fx__b js-fx-{{ l }}" cdkMenuItemRadio [cdkMenuItemChecked]="effects.level() === l"
                      (cdkMenuItemTriggered)="effects.setLevel(l)">{{ fxKey[l] | t }}</button>
            }
          </div>
        </div>
        <div class="fx js-lang-group" cdkMenuGroup role="group" aria-labelledby="lang-label">
          <p class="fx__l" id="lang-label"><svg icon="info"></svg>{{ 'menu.language' | t }}</p>
          <div class="fx__seg fx__seg--2">
            @for (l of langs; track l.code) {
              <button type="button" class="fx__b js-lang-{{ l.code }}" [attr.lang]="l.code" cdkMenuItemRadio [cdkMenuItemChecked]="i18n.lang() === l.code"
                      (cdkMenuItemTriggered)="i18n.setLang(l.code)">{{ l.label }}</button>
            }
          </div>
        </div>
        @if (voice.supported) {
          <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="voice.enabled()"
                  (cdkMenuItemTriggered)="voice.toggle()">
            <svg icon="voice"></svg>
            <span class="switch"><span class="alerts">{{ 'menu.voice' | t }}
              @if (voice.hindiMissing()) {<small class="alerts__hint js-hindi-voice-hint" role="status">{{ 'menu.noHindiVoice' | t }}</small>}
              </span><input type="checkbox" role="presentation" tabindex="-1"
                  aria-hidden="true" [checked]="voice.enabled()" /></span>
          </button>
        }
        @if (haptics.supported) {
          <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="haptics.enabled()"
                  (cdkMenuItemTriggered)="haptics.toggle()">
            <svg icon="vibrate"></svg>
            <span class="switch"><span>{{ 'menu.vibration' | t }}</span><input type="checkbox" role="presentation" tabindex="-1"
                  aria-hidden="true" [checked]="haptics.enabled()" /></span>
          </button>
        }
        @if (push.visible() && !offline()) {
          <button type="button" class="menu__item js-menu-alerts" cdkMenuItemCheckbox
                  [cdkMenuItemChecked]="push.state() === 'on'" [cdkMenuItemDisabled]="!push.actionable()"
                  (cdkMenuItemTriggered)="push.toggle()">
            <svg icon="bell"></svg>
            <span class="switch"><span class="alerts">{{ 'menu.alerts' | t }}
              @if (pushHint(); as hint) {<small class="alerts__hint" role="status">{{ hint }}</small>}
              </span>
              @if (push.actionable() || push.state() === 'busy') {
                <input type="checkbox" role="presentation" tabindex="-1" aria-hidden="true"
                       [checked]="push.state() === 'on'" [disabled]="push.state() === 'busy'" />
              }
            </span>
          </button>
        }
        <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="theme.mode() === 'dark'"
                (cdkMenuItemTriggered)="theme.toggle()">
          <svg icon="moon"></svg>
          <span class="switch"><span>{{ 'menu.dark' | t }}</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="theme.mode() === 'dark'" /></span>
        </button>
        @if (isHost()) {
          <div class="menu__sep" role="separator"></div>
          <p class="menu__label eyebrow" aria-hidden="true">{{ 'pl.host' | t }}</p>
          @if (canAddBot()) {
            <button type="button" class="menu__item js-menu-add-bot" cdkMenuItem (cdkMenuItemTriggered)="addBot.emit()">
              <svg icon="bolt"></svg>{{ 'menu.addBot' | t }}
            </button>
          }
          @if (phase() !== 'finished') {
            <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="removePlayer.emit()">
              <svg icon="user-x"></svg>{{ 'menu.removePlayer' | t }}
            </button>
          }
          @if (!offline()) {
            <button type="button" class="menu__item js-menu-tv" cdkMenuItem (cdkMenuItemTriggered)="showOnTv.emit()">
              <svg icon="devices"></svg>{{ tvScreens() > 0 ? i18n.t('menu.onTv', { n: tvScreens() }) : i18n.t('menu.showTv') }}
            </button>
            <button type="button" class="menu__item js-menu-make-host" cdkMenuItem (cdkMenuItemTriggered)="makeHost.emit()">
              <svg icon="crown"></svg>{{ 'menu.makeHost' | t }}
            </button>
          }
          @if (phase() === 'in_progress') {
            <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="endGame.emit()">
              <svg icon="stop"></svg>{{ 'menu.endGame' | t }}
            </button>
          }
          <button type="button" class="menu__item menu__item--danger js-menu-close-party" cdkMenuItem (cdkMenuItemTriggered)="closeParty.emit()">
            <svg icon="x"></svg>{{ 'room.closeLabel' | t }}
          </button>
        }
        @if (phase() === 'in_progress' && !hasQuit()) {
          <div class="menu__sep" role="separator"></div>
          <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="quit.emit()">
            <svg icon="door"></svg>{{ 'menu.quit' | t }}
          </button>
        }
        @if (phase() !== 'in_progress') {
          <div class="menu__sep" role="separator"></div>
          <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="leave.emit()">
            <svg icon="door"></svg>{{ 'room.leaveParty' | t }}
          </button>
        }
      </div>
    </ng-template>
  `,
  styles: `
    .menu-trigger{position:relative}
    .menu-tv{position:absolute;top:-4px;right:-6px;font-size:13px;line-height:1;pointer-events:none}
    .alerts{display:flex;flex-direction:column;gap:2px}
    .fx{padding:4px 12px 8px}
    .fx__l{display:flex;align-items:center;gap:12px;min-height:36px;margin:0;font-weight:600;font-size:var(--fs-md)}
    .fx__seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:3px;border-radius:12px;background:var(--inset);border:var(--bw-line) solid var(--line)}
    .fx__b{min-height:40px;padding:0 6px;border:0;border-radius:9px;background:none;font-weight:600;font-size:var(--fs-sm);color:var(--ink)}
    .fx__seg--2{grid-template-columns:repeat(2,1fr)}
    .fx__b[aria-checked="true"]{background:var(--paper);box-shadow:var(--lift-1);outline:var(--bw-line) solid var(--edge)}
    .fx__b:focus-visible{outline:3px solid var(--focus);outline-offset:-3px}
    .alerts__hint{font-weight:500;font-size:var(--fs-xs);line-height:1.3;color:var(--ink-2)}
  `,
  host: { style: 'display:contents' },
})
export class RoomMenuComponent implements OnInit {
  protected readonly sound = inject(SoundService);
  /** Spoken calls: its own switch, shown only where the browser can speak. */
  protected readonly voice = inject(VoiceService);
  /** Its own switch, shown only where the browser can vibrate (not iPhone). */
  protected readonly haptics = inject(HapticsService);
  protected readonly theme = inject(ThemeService);
  /** Full / Reduced / Off for the tension effects (Sounds stays its own switch). */
  protected readonly effects = inject(EffectsSettingsService);
  protected readonly fxLevels = EFFECTS_LEVELS;
  protected readonly i18n = inject(I18nService);
  protected readonly fxKey: Record<string, MessageKey> = { full: 'menu.fx.full', reduced: 'menu.fx.reduced', off: 'menu.fx.off' };
  protected readonly langs = LANGS.map((code) => ({ code, label: LANG_NAMES[code] }));
  /** Opt-in push alerts: shown only for accounts on a server with push keys. */
  protected readonly push = inject(PushAlertsService);
  private readonly dialogs = inject(AppDialog);
  /** Guests have no account and no place on the leaderboard (and leaving their room ends the guest pass). */
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  /** A tap on a menu item can come back as a click on the board under it. */
  protected readonly closeGuard = inject(OverlayCloseGuard);

  readonly phase = input.required<PartyStatus>();
  readonly isHost = input(false);
  /** This room's rules in one line, shown at the top of How to play. */
  readonly rules = input<string | null>(null);
  /** Quit players are watching: no Quit item. */
  readonly hasQuit = input(false);
  /** Host in setup with a free seat: "Add a bot…" (the setup cards' Add bot is off screen while a phone arranges). */
  readonly canAddBot = input(false);

  /** False in a daily challenge room: nobody else can join. */
  readonly canInvite = input(true);
  /** A game in this tab with bots: no leaderboard, profile, turn alerts, TV or host hand-over. */
  readonly offline = input(false);
  readonly invite = output<void>();
  /** Host: TVs showing this room (a small 📺 on the menu button when any). */
  readonly tvScreens = input(0);
  /** Host: pair a TV, or stop showing the room on TVs. */
  readonly showOnTv = output<void>();
  readonly removePlayer = output<void>();
  readonly addBot = output<void>();
  readonly endGame = output<void>();
  /** Host: hand the host role to another account player (they pick who in a dialog). */
  readonly makeHost = output<void>();
  /** Host: end any game and remove the room for everyone. */
  readonly closeParty = output<void>();
  readonly quit = output<void>();
  readonly leave = output<void>();

  /** Below the trigger, right edges aligned; flips above when there's no room. */
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ];

  ngOnInit(): void {
    // Push keys come from the server: an offline room never asks.
    if (!this.offline()) void this.push.load();
  }

  /** The line under "Turn alerts": why it can't be turned on, or what went wrong. */
  protected pushHint(): string | null {
    switch (this.push.state()) {
      case 'unsupported':
        return this.i18n.t('menu.alertsUnsupported');
      case 'ios-install':
        return this.i18n.t('menu.alertsIos');
      case 'blocked':
        return this.i18n.t('menu.alertsBlocked');
      case 'off': {
        const error = this.push.error();
        return error ? this.i18n.tr(error) : this.i18n.t('menu.alertsWhen');
      }
      default:
        return null;
    }
  }

  /** After a game: see the friends leaderboard. The finished room stays open to come back to. */
  protected leaderboard(): void {
    void this.router.navigate(['/leaderboard']);
  }

  /** After a game: your profile page (accounts only). The room stays open to come back to. */
  protected openProfile(): void {
    void this.router.navigate(['/profile', 'me']);
  }

  protected howTo(): void {
    openHowToPlay(this.dialogs, this.rules());
  }
}
