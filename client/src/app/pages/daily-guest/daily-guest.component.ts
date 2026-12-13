import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { GUEST_NAME_HINT, GUEST_NAME_MAX, guestNameError, tidyGuestName } from '../../core/guest-name';
import { ThemeService } from '../../core/theme.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';

/**
 * Today's daily challenge for a signed-out visitor (`/daily`): a name, then
 * the same three bots everyone faces today. Guest games are practice: they
 * never make the board.
 */
@Component({
  selector: 'app-daily-guest',
  imports: [FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <span class="spacer"></span>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Switch light or dark theme"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <app-connection-banner />
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">Daily challenge</h1>
        <p class="logo__tag">Same three bots for everyone today. Five lines wins.</p>
      </section>
      <form class="card auth__form" aria-labelledby="dguest-h" (ngSubmit)="submit()" novalidate>
        @if (errorMessage(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err }}</span></p>
        }
        <h2 class="card__title" id="dguest-h">Play as a guest</h2>
        <app-field label="Your name" [hint]="hint" [error]="nameError()">
          <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                 spellcheck="false" [attr.maxlength]="maxLength" [readonly]="loading()"
                 [attr.aria-disabled]="loading() ? 'true' : null" />
        </app-field>
        <button type="submit" class="btn btn--primary btn--block js-daily-guest" [busy]="loading()">
          {{ loading() ? 'Starting…' : "Play today's daily" }}
        </button>
        <p class="auth__foot">Guest games are practice: sign in to get on today's board and keep a streak.</p>
        <button type="button" class="btn btn--block js-signin" (click)="signIn()">Sign in with an account</button>
      </form>
    </main>
  `,
})
export class DailyGuestComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly theme = inject(ThemeService);
  readonly hint = GUEST_NAME_HINT;
  readonly maxLength = GUEST_NAME_MAX;

  name = '';
  readonly loading = signal(false);
  readonly nameError = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);

  signIn(): void {
    void this.router.navigate(['/login']);
  }

  async submit(): Promise<void> {
    if (this.loading()) return;
    const problem = guestNameError(this.name);
    this.nameError.set(problem);
    this.errorMessage.set(null);
    if (problem) return;
    this.loading.set(true);
    try {
      const code = await this.auth.startDailyAsGuest(tidyGuestName(this.name));
      await this.router.navigate(['/room', code]);
    } catch (err) {
      const unreachable = (err as { status?: number })?.status === 0;
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ??
        (unreachable ? "Couldn't reach Bingo Party. Check your connection and try again." : "Couldn't start the daily.");
      this.errorMessage.set(message);
    } finally {
      this.loading.set(false);
    }
  }
}
