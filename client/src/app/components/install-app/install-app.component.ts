import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { InstallPromptService, IosBrowser } from '../../core/install-prompt.service';
import { IconComponent } from '../../ui/icon.component';

/**
 * Lobby card that puts Bingo Party on the home screen: an "Install app"
 * button where the browser offers it (Android, desktop Chrome), or a
 * dismissible Add to Home Screen hint on iPhone/iPad, worded for the
 * browser in use (Safari, Chrome, Firefox, Edge, or a generic line). Renders
 * nothing when the app already runs from the home screen.
 */
@Component({
  selector: 'app-install-app',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  template: `
    @if (prompt.canInstall()) {
      <section class="card card--flat install js-install-card" aria-labelledby="install-h">
        <div class="card__head">
          <div>
            <h2 class="card__title" id="install-h">Play it like an app</h2>
            <p class="card__sub">Add Bingo Party to your home screen. It opens full screen, no app store needed.</p>
          </div>
          <img class="install__mark" src="icons/icon.svg" alt="" width="44" height="44" />
        </div>
        <button type="button" class="btn btn--primary btn--block js-install" (click)="prompt.install()">
          <svg icon="plus" />Install app
        </button>
      </section>
    } @else if (prompt.showIosHint()) {
      <section class="card card--flat install js-ios-hint" aria-labelledby="install-h">
        <div class="card__head">
          <h2 class="card__title" id="install-h">Add to Home Screen</h2>
          <button type="button" class="icon-btn icon-btn--plain js-dismiss" aria-label="Dismiss" (click)="prompt.dismissIosHint()">
            <svg icon="x" />
          </button>
        </div>
        <p class="card__sub js-ios-steps">
          @let steps = iosSteps[prompt.iosBrowser];
          {{ steps[0] }} <svg icon="share" class="ic--sm install__share" />{{ steps[1] }} <strong>Add to Home Screen</strong>.
          @if (prompt.iosBrowser !== 'other') {
            Bingo Party then opens full screen, like an app.
          }
        </p>
      </section>
    }
  `,
})
export class InstallAppComponent {
  protected readonly prompt = inject(InstallPromptService);
  protected readonly iosSteps = IOS_STEPS;
}

/**
 * Add to Home Screen steps per iOS browser, as [text before the share icon, text after it].
 * None of them can install in one tap (no `beforeinstallprompt` on iOS).
 * - Safari: Share is in the toolbar up to iOS 18; on iOS 26 it sits behind the ••• button.
 * - Chrome (CriOS): the share icon is in the address bar.
 * - Firefox (FxiOS): the share icon is in the address bar, also reachable from the menu.
 * - Edge (EdgiOS): the ••• menu at the bottom, then Share.
 * - Anything else (in-app browsers): open the page in Safari first.
 */
const IOS_STEPS: Record<IosBrowser, readonly [string, string]> = {
  safari: ['Tap Share', " (on newer iPhones it's under the ••• button), then"],
  chrome: ['Tap Share', ' in the address bar, then'],
  firefox: ['Tap Share', ' in the address bar (or the menu, then Share), then'],
  edge: ['Tap the menu (•••) at the bottom, then Share', ', then'],
  other: ['To add it to your home screen, open this page in Safari, then tap Share', ' and'],
};
