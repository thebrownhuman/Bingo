import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { InstallPromptService, IosBrowser } from '../../core/install-prompt.service';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { MessageKey } from '../../i18n/messages';
import { TPipe } from '../../i18n/t.pipe';

/**
 * Lobby card that puts Bingo Party on the home screen: an "Install app"
 * button where the browser offers it (Android, desktop Chrome), or a
 * dismissible Add to Home Screen hint on iPhone/iPad, worded for the
 * browser in use (Safari, Chrome, Firefox, Edge, or a generic line). Renders
 * nothing when the app already runs from the home screen.
 */
@Component({
  selector: 'app-install-app',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  template: `
    @if (prompt.canInstall()) {
      <section class="card card--flat install js-install-card" aria-labelledby="install-h">
        <div class="card__head">
          <div>
            <h2 class="card__title" id="install-h">{{ 'install.title' | t }}</h2>
            <p class="card__sub">{{ 'install.sub' | t }}</p>
          </div>
          <img class="install__mark" src="icons/icon.svg" alt="" width="44" height="44" />
        </div>
        <button type="button" class="btn btn--primary btn--block js-install" (click)="prompt.install()">
          <svg icon="plus" />{{ 'install.button' | t }}
        </button>
      </section>
    } @else if (prompt.showIosHint()) {
      <section class="card card--flat install js-ios-hint" aria-labelledby="install-h">
        <div class="card__head">
          <h2 class="card__title" id="install-h">{{ 'install.addHome' | t }}</h2>
          <button type="button" class="icon-btn icon-btn--plain js-dismiss" [attr.aria-label]="'common.dismiss' | t" (click)="prompt.dismissIosHint()">
            <svg icon="x" />
          </button>
        </div>
        <p class="card__sub js-ios-steps">
          @let steps = iosSteps(prompt.iosBrowser);
          {{ steps[0] }} <svg icon="share" class="ic--sm install__share" />{{ steps[1] }} <strong>{{ 'install.addHome' | t }}</strong>.
          @if (prompt.iosBrowser !== 'other') {
            {{ 'install.opens' | t }}
          }
        </p>
      </section>
    }
  `,
})
export class InstallAppComponent {
  protected readonly prompt = inject(InstallPromptService);
  private readonly i18n = inject(I18nService);
  protected iosSteps(browser: IosBrowser): readonly [string, string] {
    const [a, b] = IOS_STEPS[browser];
    return [this.i18n.t(a), this.i18n.t(b)];
  }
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
const IOS_STEPS: Record<IosBrowser, readonly [MessageKey, MessageKey]> = {
  safari: ['install.tapShare', 'install.safariAfter'],
  chrome: ['install.tapShare', 'install.chromeAfter'],
  firefox: ['install.tapShare', 'install.firefoxAfter'],
  edge: ['install.edgeBefore', 'install.edgeAfter'],
  other: ['install.otherBefore', 'install.otherAfter'],
};
