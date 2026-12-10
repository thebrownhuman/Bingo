import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { FlashService } from '../../core/flash.service';
import { safeRedirect } from '../../core/invite';
import { ThemeService } from '../../core/theme.service';
import { openHowToPlay } from '../../components/how-to-play/how-to-play.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';

/** Cells of the decorative hero card, and which of them are stamped. */
const HERO_CELLS = [7, 19, 3, 24, 12, 15, 1, 22, 9, 18, 4, 25, 13, 6, 21, 11, 8, 17, 20, 2, 23, 14, 5, 16, 10];
const HERO_HITS = new Set([7, 19, 3, 24, 12, 1, 9, 4, 25, 13, 6, 21, 8, 17, 16]);

@Component({
  selector: 'app-login',
  imports: [FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <span class="spacer"></span>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="How to play" aria-haspopup="dialog" (click)="howToPlay()">
        <svg icon="help" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Switch light or dark theme"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <app-connection-banner />
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">Bingo Party</h1>
        <p class="logo__tag">Five lines wins. Bring friends and phones.</p>
        <div class="auth__art" aria-hidden="true">
          <div class="mini">
            @for (n of heroCells; track n) {<i [class.h]="heroHits.has(n)">{{ n }}</i>}
          </div>
          <div class="letters">
            <span class="letter is-on">B</span><span class="letter is-on">I</span><span class="letter">N</span><span class="letter">G</span><span class="letter">O</span>
          </div>
        </div>
      </section>
      <form class="card auth__form" aria-labelledby="signin-h" (ngSubmit)="submit()" novalidate>
        @if (errorMessage(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err }}</span></p>
        } @else if (notice(); as note) {
          <p class="notice notice--warn" role="status"><svg icon="lock" /><span>{{ note }}</span></p>
        } @else if (inviteCode) {
          <p class="notice notice--ticket" role="status"><span class="k">Invite</span><span>Sign in to join room <b>{{ inviteCode }}</b></span></p>
        }
        <h2 class="card__title" id="signin-h">Sign in</h2>
        <app-field label="Username">
          <input fieldInput name="username" [(ngModel)]="username" autocomplete="username" autocapitalize="none"
                 spellcheck="false" [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
        </app-field>
        <app-field label="Password" [revealable]="true">
          <input fieldInput type="password" name="password" [(ngModel)]="password" autocomplete="current-password"
                 [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
        </app-field>
        <label class="check"><input type="checkbox" name="rememberMe" [(ngModel)]="rememberMe" />Remember me on this device</label>
        <button type="submit" class="btn btn--primary btn--block" [busy]="loading()">
          {{ loading() ? 'Signing in…' : 'Sign in' }}
        </button>
        <p class="auth__foot">No account? Your host adds players.</p>
      </form>
    </main>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(AppDialog);
  readonly theme = inject(ThemeService);

  readonly heroCells = HERO_CELLS;
  readonly heroHits = HERO_HITS;

  username = '';
  password = '';
  rememberMe = false;
  readonly loading = signal(false);
  /** Carried in from elsewhere, e.g. "Session expired, please sign in again." */
  readonly notice = signal<string | null>(inject(FlashService).consume());
  readonly errorMessage = signal<string | null>(null);

  /** Where to go after signing in, e.g. `/join/7K4P` from an invite link. */
  private readonly redirect = safeRedirect(inject(ActivatedRoute).snapshot.queryParamMap.get('redirect'));
  /** Shown above the form when the visitor arrived through an invite link. */
  readonly inviteCode = this.redirect?.match(/^\/join\/([A-Za-z0-9]{4})$/)?.[1]?.toUpperCase() ?? null;

  howToPlay(): void {
    openHowToPlay(this.dialogs);
  }

  async submit(): Promise<void> {
    if (this.loading()) return;
    if (!this.username.trim() || !this.password) {
      this.errorMessage.set('Enter a username and password.');
      return;
    }
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      await this.auth.login(this.username.trim(), this.password, this.rememberMe);
      this.router.navigateByUrl(this.redirect ?? '/lobby');
    } catch (err) {
      const unreachable = (err as { status?: number })?.status === 0;
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ??
        (unreachable
          ? "Couldn't reach Bingo Party. Check your connection and try again."
          : "Couldn't sign in. Check your username and password.");
      this.errorMessage.set(message);
    } finally {
      this.loading.set(false);
    }
  }
}
