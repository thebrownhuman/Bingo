import { CdkMenu, CdkMenuItem, CdkMenuItemCheckbox, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { HapticsService } from '../../core/haptics.service';
import { PartyStatus } from '../../core/models';
import { SoundService } from '../../core/sound.service';
import { ThemeService } from '../../core/theme.service';
import { VoiceService } from '../../core/voice.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { OverlayCloseGuard } from '../../ui/overlay-close-guard';
import { IconComponent } from '../../ui/icon.component';
import { openHowToPlay } from '../how-to-play/how-to-play.component';

/**
 * The room's "⋯" menu (CDK Menu: arrow keys, Esc, focus return). Holds the
 * settings that used to float as buttons (sounds, spoken calls and vibration
 * where the browser can, dark mode), how to play, and the room actions for the current phase. The page owns what each
 * action does.
 */
@Component({
  selector: 'app-room-menu',
  imports: [CdkMenuTrigger, CdkMenu, CdkMenuItem, CdkMenuItemCheckbox, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="icon-btn" aria-label="Room menu" [cdkMenuTriggerFor]="menu"
            [cdkMenuPosition]="positions" (cdkMenuClosed)="closeGuard.markClosed()">
      <svg icon="more"></svg>
    </button>
    <ng-template #menu>
      <div class="menu" cdkMenu aria-label="Room menu">
        <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="howTo()">
          <svg icon="help"></svg>How to play
        </button>
        @if (phase() === 'setup') {
          <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="invite.emit()">
            <svg icon="qr"></svg>Show invite code
          </button>
        }
        <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="!sound.muted()"
                (cdkMenuItemTriggered)="sound.toggleMute()">
          <svg icon="sound"></svg>
          <span class="switch"><span>Sounds</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="!sound.muted()" /></span>
        </button>
        @if (voice.supported) {
          <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="voice.enabled()"
                  (cdkMenuItemTriggered)="voice.toggle()">
            <svg icon="voice"></svg>
            <span class="switch"><span>Voice</span><input type="checkbox" role="presentation" tabindex="-1"
                  aria-hidden="true" [checked]="voice.enabled()" /></span>
          </button>
        }
        @if (haptics.supported) {
          <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="haptics.enabled()"
                  (cdkMenuItemTriggered)="haptics.toggle()">
            <svg icon="vibrate"></svg>
            <span class="switch"><span>Vibration</span><input type="checkbox" role="presentation" tabindex="-1"
                  aria-hidden="true" [checked]="haptics.enabled()" /></span>
          </button>
        }
        <button type="button" class="menu__item" cdkMenuItemCheckbox [cdkMenuItemChecked]="theme.mode() === 'dark'"
                (cdkMenuItemTriggered)="theme.toggle()">
          <svg icon="moon"></svg>
          <span class="switch"><span>Dark mode</span><input type="checkbox" role="presentation" tabindex="-1"
                aria-hidden="true" [checked]="theme.mode() === 'dark'" /></span>
        </button>
        @if (isHost() && phase() !== 'finished') {
          <div class="menu__sep" role="separator"></div>
          <p class="menu__label eyebrow" aria-hidden="true">Host</p>
          @if (canAddBot()) {
            <button type="button" class="menu__item js-menu-add-bot" cdkMenuItem (cdkMenuItemTriggered)="addBot.emit()">
              <svg icon="bolt"></svg>Add a bot…
            </button>
          }
          <button type="button" class="menu__item" cdkMenuItem (cdkMenuItemTriggered)="removePlayer.emit()">
            <svg icon="user-x"></svg>Remove a player…
          </button>
          @if (phase() === 'in_progress') {
            <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="endGame.emit()">
              <svg icon="stop"></svg>End game for everyone
            </button>
          }
        }
        @if (phase() === 'in_progress' && !hasQuit()) {
          <div class="menu__sep" role="separator"></div>
          <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="quit.emit()">
            <svg icon="door"></svg>Quit this game
          </button>
        }
        @if (phase() !== 'in_progress') {
          <div class="menu__sep" role="separator"></div>
          <button type="button" class="menu__item menu__item--danger" cdkMenuItem (cdkMenuItemTriggered)="leave.emit()">
            <svg icon="door"></svg>Leave party
          </button>
        }
      </div>
    </ng-template>
  `,
  host: { style: 'display:contents' },
})
export class RoomMenuComponent {
  protected readonly sound = inject(SoundService);
  /** Spoken calls: its own switch, shown only where the browser can speak. */
  protected readonly voice = inject(VoiceService);
  /** Its own switch, shown only where the browser can vibrate (not iPhone). */
  protected readonly haptics = inject(HapticsService);
  protected readonly theme = inject(ThemeService);
  private readonly dialogs = inject(AppDialog);
  /** A tap on a menu item can come back as a click on the board under it. */
  protected readonly closeGuard = inject(OverlayCloseGuard);

  readonly phase = input.required<PartyStatus>();
  readonly isHost = input(false);
  /** Quit players are watching: no Quit item. */
  readonly hasQuit = input(false);
  /** Host in setup with a free seat: "Add a bot…" (the setup cards' Add bot is off screen while a phone arranges). */
  readonly canAddBot = input(false);

  readonly invite = output<void>();
  readonly removePlayer = output<void>();
  readonly addBot = output<void>();
  readonly endGame = output<void>();
  readonly quit = output<void>();
  readonly leave = output<void>();

  /** Below the trigger, right edges aligned; flips above when there's no room. */
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ];

  protected howTo(): void {
    openHowToPlay(this.dialogs);
  }
}
