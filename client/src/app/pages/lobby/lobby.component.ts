import { Component, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { LayoutModule } from '@progress/kendo-angular-layout';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { InputsModule } from '@progress/kendo-angular-inputs';
import { DialogModule } from '@progress/kendo-angular-dialog';
import { IndicatorsModule } from '@progress/kendo-angular-indicators';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { FlashService } from '../../core/flash.service';
import { AdminService, ManagedUser } from '../../core/admin.service';
import { PlayerProfile, PlayerProfileService } from '../../core/player-profile.service';
import { newPasswordError } from '../../core/password-rules';
import { HowToPlayComponent } from '../../components/how-to-play/how-to-play.component';

@Component({
  selector: 'app-lobby',
  standalone: true,
  imports: [CommonModule, FormsModule, LayoutModule, ButtonsModule, InputsModule, DialogModule, IndicatorsModule, HowToPlayComponent],
  templateUrl: './lobby.component.html',
})
export class LobbyComponent implements OnInit {
  roomCodeInput = '';
  /** Attributes for the real <input> inside the room-code textbox (label target, phone keyboard hints). */
  readonly roomCodeAttributes = {
    id: 'room-code-input',
    autocapitalize: 'characters',
    autocomplete: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    inputmode: 'text',
    enterkeyhint: 'go',
  };
  howToPlayOpen = signal(false);
  errorMessage = signal<string | null>(null);
  busy = signal(false);

  managedUsers = signal<ManagedUser[]>([]);
  newUsername = '';
  newPassword = '';
  newDisplayName = '';
  managePlayersError = signal<string | null>(null);
  managePlayersBusy = signal(false);

  profile = signal<PlayerProfile | null>(null);
  profileLoading = signal(false);

  changePasswordCurrent = '';
  changePasswordNew = '';
  changePasswordConfirm = '';
  changePasswordError = signal<string | null>(null);
  changePasswordSuccess = signal(false);
  changePasswordBusy = signal(false);

  passwordResetUserId = signal<string | null>(null);
  passwordResetValue = '';
  passwordResetError = signal<string | null>(null);
  passwordResetBusy = signal(false);

  constructor(
    public auth: AuthService,
    public socket: SocketService,
    private router: Router,
    private admin: AdminService,
    private playerProfile: PlayerProfileService,
    private flash: FlashService
  ) {}

  ngOnInit(): void {
    // E.g. a failed join from the room screen, which redirected here.
    const carried = this.flash.consume();
    if (carried) this.errorMessage.set(carried);
    this.socket.connect();
    if (this.isAdminTier) {
      this.refreshUsers();
    }
  }

  /** 'admin' and 'super_admin' both get party-hosting and player-management access. */
  get isAdminTier(): boolean {
    return this.auth.user?.role === 'admin' || this.auth.user?.role === 'super_admin';
  }

  get initials(): string {
    const name = this.auth.user?.displayName ?? '?';
    return name
      .split(' ')
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }

  async createParty(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    let ack;
    try {
      ack = await this.socket.createParty();
    } finally {
      this.busy.set(false);
    }
    if (!ack.ok) {
      this.errorMessage.set(ack.error ?? 'Could not create a party.');
      return;
    }
    this.router.navigate(['/room', ack['roomCode']]);
  }

  async joinParty(): Promise<void> {
    const code = this.roomCodeInput.trim().toUpperCase();
    if (!code) {
      this.errorMessage.set('Enter a room code.');
      return;
    }
    if (this.busy()) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    let ack;
    try {
      ack = await this.socket.joinParty(code);
    } finally {
      this.busy.set(false);
    }
    if (!ack.ok) {
      this.errorMessage.set(ack.error ?? 'Could not join that room.');
      return;
    }
    this.router.navigate(['/room', code]);
  }

  /**
   * The room to offer a way back into: the party this account is live in,
   * or else a finished game it's still part of (to see results / play again).
   */
  get returnRoomCode(): string | null {
    const live = this.socket.liveRoomCode();
    if (live) return live;
    const state = this.socket.state();
    const me = state?.players.find((p) => p.userId === this.auth.user?.userId);
    return state?.status === 'finished' && me && !me.quit ? state.roomCode : null;
  }

  /** Jumps back into the party this account is in, without re-entering a room code. */
  backToParty(): void {
    const roomCode = this.returnRoomCode;
    if (!roomCode) return;
    this.router.navigate(['/room', roomCode]);
  }

  logout(): void {
    this.socket.disconnect();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  async openMyProfile(): Promise<void> {
    if (!this.auth.user) return;
    this.profileLoading.set(true);
    try {
      this.profile.set(await this.playerProfile.getProfile(this.auth.user.username));
    } catch {
      this.errorMessage.set('Could not load your profile.');
    } finally {
      this.profileLoading.set(false);
    }
  }

  closeProfile(): void {
    this.profile.set(null);
    this.changePasswordCurrent = '';
    this.changePasswordNew = '';
    this.changePasswordConfirm = '';
    this.changePasswordError.set(null);
    this.changePasswordSuccess.set(false);
  }

  async changeMyPassword(): Promise<void> {
    this.changePasswordError.set(null);
    this.changePasswordSuccess.set(false);
    if (!this.changePasswordCurrent || !this.changePasswordNew) {
      this.changePasswordError.set('Enter your current and new password.');
      return;
    }
    const ruleError = newPasswordError(this.changePasswordNew);
    if (ruleError) {
      this.changePasswordError.set(ruleError);
      return;
    }
    if (this.changePasswordNew !== this.changePasswordConfirm) {
      this.changePasswordError.set('New passwords do not match.');
      return;
    }
    this.changePasswordBusy.set(true);
    try {
      // The server signs out our other devices and hands this tab a fresh
      // token; keep this tab's socket on it instead of reconnecting.
      const token = await this.auth.changePassword(this.changePasswordCurrent, this.changePasswordNew, this.socket.socketId);
      if (token) this.socket.adoptToken(token);
      this.changePasswordSuccess.set(true);
      this.changePasswordCurrent = '';
      this.changePasswordNew = '';
      this.changePasswordConfirm = '';
    } catch (err) {
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? 'Could not change password.';
      this.changePasswordError.set(message);
    } finally {
      this.changePasswordBusy.set(false);
    }
  }

  private async refreshUsers(): Promise<void> {
    try {
      this.managedUsers.set(await this.admin.listUsers());
    } catch {
      this.managePlayersError.set('Could not load player accounts.');
    }
  }

  async addPlayer(): Promise<void> {
    if (!this.newUsername.trim() || !this.newPassword || !this.newDisplayName.trim()) {
      this.managePlayersError.set('Fill in username, password, and display name.');
      return;
    }
    const passwordRuleError = newPasswordError(this.newPassword);
    if (passwordRuleError) {
      this.managePlayersError.set(passwordRuleError);
      return;
    }
    this.managePlayersBusy.set(true);
    this.managePlayersError.set(null);
    try {
      await this.admin.createPlayer(this.newUsername.trim(), this.newPassword, this.newDisplayName.trim());
      this.newUsername = '';
      this.newPassword = '';
      this.newDisplayName = '';
      await this.refreshUsers();
    } catch (err) {
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? 'Could not create account.';
      this.managePlayersError.set(message);
    } finally {
      this.managePlayersBusy.set(false);
    }
  }

  async removePlayer(userId: string): Promise<void> {
    this.managePlayersBusy.set(true);
    this.managePlayersError.set(null);
    try {
      await this.admin.deletePlayer(userId);
      await this.refreshUsers();
    } catch (err) {
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? 'Could not delete account.';
      this.managePlayersError.set(message);
    } finally {
      this.managePlayersBusy.set(false);
    }
  }

  openPasswordReset(userId: string): void {
    this.passwordResetUserId.set(userId);
    this.passwordResetValue = '';
    this.passwordResetError.set(null);
  }

  cancelPasswordReset(): void {
    this.passwordResetUserId.set(null);
    this.passwordResetValue = '';
    this.passwordResetError.set(null);
  }

  async submitPasswordReset(userId: string): Promise<void> {
    const ruleError = newPasswordError(this.passwordResetValue);
    if (ruleError) {
      this.passwordResetError.set(ruleError);
      return;
    }
    this.passwordResetBusy.set(true);
    this.passwordResetError.set(null);
    try {
      await this.admin.changePlayerPassword(userId, this.passwordResetValue);
      this.cancelPasswordReset();
    } catch (err) {
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? 'Could not change password.';
      this.passwordResetError.set(message);
    } finally {
      this.passwordResetBusy.set(false);
    }
  }
}
