import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { safeRedirect } from '../../core/invite';
import { newPasswordError, passwordBytes, PASSWORD_MAX_BYTES } from '../../core/password-rules';
import { SocketService } from '../../core/socket.service';
import { ThemeService } from '../../core/theme.service';
import { PasswordRulesComponent } from '../../components/shared/password-rules.component';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { I18nService } from '../../i18n/i18n.service';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

function apiErrorMessage(err: unknown, fallback: string): string {
  return (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? fallback;
}

/**
 * Forced password change: shown after signing in with a password someone
 * else set (the seed, an admin creating the account or resetting it). The
 * server refuses everything else until it is changed, and the route guards
 * keep the session here; signing out is the only other way off this screen.
 */
@Component({
  selector: 'app-change-password',
  imports: [TPipe, TrPipe, LangSwitchComponent, FormsModule, PasswordRulesComponent, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <span class="spacer"></span>
      <app-lang-switch />
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.theme' | t"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <p class="logo__word">Bingo Party</p>
        <p class="logo__tag">{{ 'cp.tag' | t }}</p>
      </section>
      <form class="card auth__form" aria-labelledby="cp-h" (ngSubmit)="submit()" novalidate>
        @if (errorMessage(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
        } @else {
          <p class="notice notice--warn js-why"><svg icon="lock" /><span>{{ 'cp.why' | t }}</span></p>
        }
        <h1 class="card__title" id="cp-h">{{ 'cp.title' | t }}</h1>
        <p class="sm muted">{{ 'cp.signedInAs' | t }} <b>{{ displayName }}</b> ({{ username }})</p>
        <!-- Lets password managers file the new password under this account. -->
        <input type="text" name="username" autocomplete="username" [value]="username" readonly hidden />
        <app-field [label]="'cp.current' | t" [hint]="'cp.currentHint' | t" [revealable]="true" [error]="currentError() | tr">
          <input fieldInput type="password" name="current" autocomplete="current-password"
                 [ngModel]="current()" (ngModelChange)="current.set($event)" [readonly]="busy()" />
        </app-field>
        <app-field [label]="'cp.new' | t" [revealable]="true" [count]="next() ? nextBytes() : ''" [error]="nextError() | tr">
          <input fieldInput type="password" name="next" autocomplete="new-password"
                 [ngModel]="next()" (ngModelChange)="next.set($event)" [readonly]="busy()" />
          <app-password-rules fieldExtra [password]="next()" />
        </app-field>
        <app-field [label]="'cp.confirm' | t" [revealable]="true" [error]="confirmError() | tr">
          <input fieldInput type="password" name="confirm" autocomplete="new-password"
                 [ngModel]="confirm()" (ngModelChange)="confirm.set($event)" [readonly]="busy()" />
        </app-field>
        <button type="submit" class="btn btn--primary btn--block js-save" [busy]="busy()">
          <svg icon="key" />{{ (busy() ? 'cp.saving' : 'cp.save') | t }}
        </button>
        <button type="button" class="btn btn--ghost btn--block js-signout" (click)="signOut()">{{ 'cp.signOut' | t }}</button>
      </form>
    </main>
  `,
})
export class ChangePasswordComponent {
  private readonly auth = inject(AuthService);
  private readonly socket = inject(SocketService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18nService);

  readonly displayName = this.auth.user?.displayName ?? '';
  readonly username = this.auth.user?.username ?? '';
  /** Where to go once changed, e.g. `/join/7K4P` from an invite link; the lobby otherwise. */
  private readonly redirect = safeRedirect(inject(ActivatedRoute).snapshot.queryParamMap.get('redirect'));

  readonly current = signal('');
  readonly next = signal('');
  readonly confirm = signal('');
  readonly nextBytes = computed(() => this.i18n.t('lobby.bytes', { n: passwordBytes(this.next()), max: PASSWORD_MAX_BYTES }));

  readonly busy = signal(false);
  /** Shown at the top of the form (role="alert"); the field errors below say the same next to the field. */
  readonly errorMessage = signal<string | null>(null);
  readonly currentError = signal<string | null>(null);
  readonly nextError = signal<string | null>(null);
  readonly confirmError = signal<string | null>(null);

  async submit(): Promise<void> {
    if (this.busy()) return;
    const problem = this.validate();
    if (problem) {
      this.errorMessage.set(problem);
      return;
    }
    this.errorMessage.set(null);
    this.busy.set(true);
    try {
      await this.auth.changePassword(this.current(), this.next());
      this.toasts.success(this.i18n.t('cp.changed'), { icon: 'key', detail: this.i18n.t('cp.changedSub') });
      await this.router.navigateByUrl(this.redirect ?? '/lobby');
    } catch (err) {
      const message = apiErrorMessage(err, 'Could not change your password. Try again.');
      this.errorMessage.set(message);
      // A wrong current password belongs to that field; everything else (rate limit, network) only up top.
      if (err instanceof HttpErrorResponse && err.status === 401) this.currentError.set(message);
      else if (err instanceof HttpErrorResponse && err.status === 400) this.nextError.set(message);
    } finally {
      this.busy.set(false);
    }
  }

  signOut(): void {
    this.socket.disconnect();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  /** Sets every field error and returns the first one, or null when the form can go to the server. */
  private validate(): string | null {
    const current = this.current();
    const next = this.next();
    const currentError = current ? null : 'Enter your current password.';
    let nextError = next ? newPasswordError(next) : 'Enter a new password.';
    if (!nextError && next === current) nextError = 'Choose a password that is different from your current one.';
    const confirmError = !nextError && this.confirm() !== next ? 'New passwords do not match.' : null;
    this.currentError.set(currentError);
    this.nextError.set(nextError);
    this.confirmError.set(confirmError);
    return currentError ?? nextError ?? confirmError;
  }
}
