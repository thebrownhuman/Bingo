import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { LayoutModule } from '@progress/kendo-angular-layout';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { InputsModule } from '@progress/kendo-angular-inputs';
import { LabelModule } from '@progress/kendo-angular-label';
import { IndicatorsModule } from '@progress/kendo-angular-indicators';
import { AuthService } from '../../core/auth.service';
import { FlashService } from '../../core/flash.service';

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
      this.router.navigate(['/lobby']);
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
