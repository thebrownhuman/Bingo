import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { GUEST_NAME_MAX, guestNameError, guestNameHint, tidyGuestName } from '../../core/guest-name';
import { ThemeService } from '../../core/theme.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

/**
 * Today's daily challenge for a signed-out visitor (`/daily`): a name, then
 * the same three bots everyone faces today. Guest games are practice: they
 * never make the board.
 */
@Component({
  selector: 'app-daily-guest',
  imports: [TPipe, TrPipe, LangSwitchComponent, FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent],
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
    <app-connection-banner />
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">{{ 'dg.title' | t }}</h1>
        <p class="logo__tag">{{ 'dg.tag' | t }}</p>
      </section>
      <form class="card auth__form" aria-labelledby="dguest-h" (ngSubmit)="submit()" novalidate>
        @if (errorMessage(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
        }
        <h2 class="card__title" id="dguest-h">{{ 'dg.guest' | t }}</h2>
        <app-field [label]="'gj.name' | t" [hint]="hint()" [error]="nameError()">
          <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                 spellcheck="false" [attr.maxlength]="maxLength" [readonly]="loading()"
                 [attr.aria-disabled]="loading() ? 'true' : null" />
        </app-field>
        <button type="submit" class="btn btn--primary btn--block js-daily-guest" [busy]="loading()">
          {{ (loading() ? 'dg.starting' : 'dg.play') | t }}
        </button>
        <p class="auth__foot">{{ 'dg.foot' | t }}</p>
        <button type="button" class="btn btn--block js-signin" (click)="signIn()">{{ 'gj.signIn' | t }}</button>
      </form>
    </main>
  `,
})
export class DailyGuestComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18nService);
  readonly hint = computed(() => guestNameHint(this.i18n.lang()));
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
    const problem = guestNameError(this.name, this.i18n.lang());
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
