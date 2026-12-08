import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { LayoutModule } from '@progress/kendo-angular-layout';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { InputsModule } from '@progress/kendo-angular-inputs';
import { LabelModule } from '@progress/kendo-angular-label';
import { IndicatorsModule } from '@progress/kendo-angular-indicators';
import { AuthService } from '../../core/auth.service';
import { FlashService } from '../../core/flash.service';
import { safeRedirect } from '../../core/invite';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [FormsModule, LayoutModule, ButtonsModule, InputsModule, LabelModule, IndicatorsModule],
  templateUrl: './login.component.html',
})
export class LoginComponent {
  username = '';
  password = '';
  rememberMe = false;
  loading = signal(false);
  /** E.g. "Session expired, please sign in again." when the server refused a stored token. */
  errorMessage = signal<string | null>(inject(FlashService).consume());

  /** Where to go after signing in, e.g. `/join/7K4P` from an invite link. */
  private readonly redirect = safeRedirect(inject(ActivatedRoute).snapshot.queryParamMap.get('redirect'));
  /** Shown above the form when the visitor arrived through an invite link. */
  readonly inviteCode = this.redirect?.match(/^\/join\/([A-Za-z0-9]{4})$/)?.[1]?.toUpperCase() ?? null;

  constructor(private auth: AuthService, private router: Router) {}

  async submit(): Promise<void> {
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
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ??
        "Couldn't sign in. Check your credentials.";
      this.errorMessage.set(message);
    } finally {
      this.loading.set(false);
    }
  }
}
