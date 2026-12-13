import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { PlayerProfile, PlayerProfileService } from '../../core/player-profile.service';
import { ProfileService } from '../../core/profile.service';
import { newPasswordError, passwordBytes, PASSWORD_MAX_BYTES } from '../../core/password-rules';
import { PasswordRulesComponent } from '../../components/shared/password-rules.component';
import { GameListComponent, GameStatsComponent } from './game-stats.component';
import { AvatarComponent } from '../../ui/avatar.component';
import { ButtonComponent } from '../../ui/button.component';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { SpinnerComponent } from '../../ui/spinner.component';

/** 'signout' asks the lobby to sign this device out. */
export type ProfileResult = 'signout' | undefined;

export function apiErrorMessage(err: unknown, fallback: string): string {
  return (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? fallback;
}

/** Your profile: stats, recent games, change password and sign out. */
@Component({
  selector: 'app-profile-dialog',
  imports: [
    FormsModule,
    PasswordRulesComponent,
    GameStatsComponent,
    GameListComponent,
    AvatarComponent,
    ButtonComponent,
    DialogShellComponent,
    FieldComponent,
    FieldInputDirective,
    IconComponent,
    SpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell closable heading="Your profile">
      <div class="row profile__who">
        <app-avatar size="lg" [name]="displayName" [avatar]="myAvatar()" />
        <div>
          <p class="h3">{{ displayName }}</p>
          <p class="sm muted">{{ roleLabel }} · {{ username }}</p>
        </div>
      </div>
      <div dialogExtra class="stack profile__body">
        @if (profile(); as p) {
          <app-game-stats [profile]="p" />
          @if (p.games.length) {
            <app-game-list [games]="p.games" />
          } @else {
            <p class="sm muted">No games yet. Your wins and history show up here.</p>
          }
        } @else if (loadError()) {
          <p class="notice notice--error" role="alert"><svg icon="alert" /><span>{{ loadError() }}</span></p>
        } @else {
          <app-spinner label="Loading your games" />
        }

        <form class="stack profile__pw" aria-labelledby="cp-h" (ngSubmit)="changePassword()" novalidate>
          <h3 class="h3" id="cp-h">Change password</h3>
          <app-field label="Current password" [revealable]="true">
            <input fieldInput type="password" name="current" autocomplete="current-password" [(ngModel)]="current" />
          </app-field>
          <app-field label="New password" [revealable]="true" [count]="next ? nextBytes() : ''" [error]="pwError()">
            <input fieldInput type="password" name="next" autocomplete="new-password" [ngModel]="next" (ngModelChange)="setNext($event)" />
            <app-password-rules fieldExtra [password]="next" />
          </app-field>
          <app-field label="Confirm new password" [revealable]="true">
            <input fieldInput type="password" name="confirm" autocomplete="new-password" [(ngModel)]="confirm" />
          </app-field>
          @if (pwDone()) {
            <p class="notice js-pw-done" role="status"><svg icon="check" /><span>Password changed. Your other devices were signed out.</span></p>
          }
          <button type="submit" class="btn btn--sm" [busy]="pwBusy()"><svg icon="key" />Change password</button>
        </form>
      </div>
      <button dialogAction type="button" class="btn btn--ghost btn--danger-text js-signout" (click)="ref.close('signout')">Sign out</button>
      <button dialogAction type="button" class="btn" (click)="ref.close()">Close</button>
    </app-dialog-shell>
  `,
})
export class ProfileDialogComponent implements OnInit {
  protected readonly ref = inject<DialogRef<ProfileResult>>(DialogRef);
  private readonly auth = inject(AuthService);
  private readonly socket = inject(SocketService);
  private readonly profiles = inject(PlayerProfileService);

  readonly displayName = this.auth.user?.displayName ?? '';
  protected readonly myAvatar = inject(ProfileService).myAvatar;
  readonly username = this.auth.user?.username ?? '';
  readonly roleLabel =
    this.auth.user?.role === 'super_admin' ? 'Super admin' : this.auth.user?.role === 'admin' ? 'Admin' : 'Player';

  readonly profile = signal<PlayerProfile | null>(null);
  readonly loadError = signal<string | null>(null);

  current = '';
  next = '';
  confirm = '';
  private readonly nextValue = signal('');
  readonly nextBytes = computed(() => `${passwordBytes(this.nextValue())} / ${PASSWORD_MAX_BYTES} bytes`);
  readonly pwError = signal<string | null>(null);
  readonly pwBusy = signal(false);
  readonly pwDone = signal(false);

  async ngOnInit(): Promise<void> {
    if (!this.username) return;
    try {
      this.profile.set(await this.profiles.getProfile(this.username));
    } catch {
      this.loadError.set('Could not load your games.');
    }
  }

  setNext(value: string): void {
    this.next = value;
    this.nextValue.set(value);
  }

  async changePassword(): Promise<void> {
    if (this.pwBusy()) return;
    this.pwError.set(null);
    this.pwDone.set(false);
    if (!this.current || !this.next) {
      this.pwError.set('Enter your current and new password.');
      return;
    }
    const ruleError = newPasswordError(this.next);
    if (ruleError) {
      this.pwError.set(ruleError);
      return;
    }
    if (this.next !== this.confirm) {
      this.pwError.set('New passwords do not match.');
      return;
    }
    this.pwBusy.set(true);
    try {
      // The server signs out our other devices and hands this tab a fresh
      // token; keep this tab's socket on it instead of reconnecting.
      const token = await this.auth.changePassword(this.current, this.next, this.socket.socketId);
      if (token) this.socket.adoptToken(token);
      this.pwDone.set(true);
      this.current = '';
      this.setNext('');
      this.confirm = '';
    } catch (err) {
      this.pwError.set(apiErrorMessage(err, 'Could not change password.'));
    } finally {
      this.pwBusy.set(false);
    }
  }
}
