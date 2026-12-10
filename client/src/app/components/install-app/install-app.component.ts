import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { InstallPromptService } from '../../core/install-prompt.service';
import { IconComponent } from '../../ui/icon.component';

/**
 * Lobby card that puts Bingo Party on the home screen: an "Install app"
 * button where the browser offers it (Android, desktop Chrome), or a
 * dismissible Share → Add to Home Screen hint on iPhone/iPad. Renders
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
        <p class="card__sub">
          Tap Share <svg icon="share" class="ic--sm install__share" /> then <strong>Add to Home Screen</strong>.
          Bingo Party then opens full screen, like an app.
        </p>
      </section>
    }
  `,
})
export class InstallAppComponent {
  protected readonly prompt = inject(InstallPromptService);
}
