import { ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { FlashService } from '../../core/flash.service';
import { ThemeService } from '../../core/theme.service';
import { AdminService, ManagedUser } from '../../core/admin.service';
import { PlayerProfile, PlayerProfileService } from '../../core/player-profile.service';
import { ProfileService } from '../../core/profile.service';
import { MAX_PLAYERS, MIN_PLAYERS } from '../../core/models';
import { newPasswordError, passwordBytes, PASSWORD_MAX_BYTES } from '../../core/password-rules';
import { openHowToPlay } from '../../components/how-to-play/how-to-play.component';
import { openQrScanner } from '../../components/qr-scanner/open-qr-scanner';
import { InstallAppComponent } from '../../components/install-app/install-app.component';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { PasswordRulesComponent } from '../../components/shared/password-rules.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { ToastService } from '../../ui/toast.service';
import { AvatarComponent } from '../../ui/avatar.component';
import { ButtonComponent } from '../../ui/button.component';
import { ChipComponent } from '../../ui/chip.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { isSpeed } from '../../core/game-rules';
import { IconComponent } from '../../ui/icon.component';
import { GameListComponent, GameStatsComponent } from './game-stats.component';
import { DailyCardComponent } from '../../components/daily/daily-card.component';
import { GameNightCardComponent } from '../../components/gamenight/gamenight-card.component';
import { ProfileDialogComponent, ProfileResult, apiErrorMessage } from './profile-dialog.component';

/** Seats a new party starts with on the stepper. */
export const DEFAULT_SEATS = 6;

@Component({
  selector: 'app-lobby',
  imports: [
    FormsModule,
    PasswordRulesComponent,
    AvatarComponent,
    ButtonComponent,
    ChipComponent,
    FieldComponent,
    FieldInputDirective,
    IconComponent,
    GameStatsComponent,
    GameListComponent,
    InstallAppComponent,
    ConnectionBannerComponent,
    DailyCardComponent,
    GameNightCardComponent,
  ],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `.prow__god{justify-content:flex-start;min-height:36px;font-size:var(--fs-sm);font-weight:600;color:var(--ink-2)}.prow__god input{transform:scale(.75);transform-origin:left center}`,
  template: `
    <header class="topbar">
      <div class="brand"><span class="brandmark" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span></span><span>Bingo Party</span></div>
      <span class="spacer"></span>
      <button type="button" class="icon-btn icon-btn--plain js-leaderboard" aria-label="Leaderboard" (click)="openLeaderboard()">
        <svg icon="trophy" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="How to play" aria-haspopup="dialog" (click)="howToPlay()">
        <svg icon="help" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Switch light or dark theme"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain js-profile" aria-label="Your profile" (click)="openMyProfile()">
        <app-avatar size="sm" [name]="displayName" [avatar]="myAvatar()" />
      </button>
    </header>
    <app-connection-banner />

    <main class="main lobby">
      <div class="lobby__hello">
        <p class="eyebrow">Signed in as {{ displayName }}</p>
        <h1 class="h1">Ready for a game?</h1>
      </div>

      @if (returnRoom(); as r) {
        <section class="card lobby__wide lobby__return" aria-labelledby="rt">
          <div class="card__head">
            <div>
              <h2 class="card__title" id="rt">{{ r.title }}</h2>
              <p class="sm lobby__return-sub">{{ r.detail }}</p>
            </div>
            <app-avatar size="md" [name]="displayName" [avatar]="myAvatar()" />
          </div>
          <button type="button" class="btn btn--primary btn--block js-return" (click)="backToParty()"><svg icon="arrow" />{{ r.action }}</button>
        </section>
      }

      <app-daily-card [disabled]="inParty()" />
      <app-gamenight-card [disabled]="inParty()" />

      <section class="card lobby__create" aria-labelledby="ch">
        <h2 class="card__title" id="ch">Host a party</h2>
        <p class="card__sub">You get a room code to share. Friends join with the code or link.</p>
        <div class="seats">
          <div class="seats__t">
            <span class="field__label" id="seats-l">Seats</span>
            <span class="field__hint" id="seats-h">{{ minSeats }} to {{ maxSeats }}. Can't change once the room is open.</span>
          </div>
          <div class="stepper" role="group" aria-labelledby="seats-l" aria-describedby="seats-h">
            <button type="button" class="js-fewer" aria-label="Fewer seats" [disabled]="seats() <= minSeats || inParty()" (click)="stepSeats(-1)">
              <svg icon="minus" />
            </button>
            <output class="num" aria-live="polite">{{ seats() }}</output>
            <button type="button" class="js-more" aria-label="More seats" [disabled]="seats() >= maxSeats || inParty()" (click)="stepSeats(1)">
              <svg icon="plus" />
            </button>
          </div>
        </div>
        <button type="button" class="btn btn--primary btn--block js-create" [busy]="busy() === 'create'"
                [disabled]="inParty()" [attr.aria-describedby]="inParty() ? 'leave-h' : null" (click)="createParty()">
          <svg icon="plus" />Create party
        </button>
        <button type="button" class="btn btn--ghost btn--block js-practice" [busy]="busy() === 'practice'"
                [disabled]="inParty()" (click)="practice()">
          <svg icon="bolt" />Practice vs bot
        </button>
        <button type="button" class="btn btn--ghost btn--block js-offline" (click)="playOffline()">
          <svg icon="users" />Play with bots offline
        </button>
        @if (inParty()) {
          <p class="field__hint" id="leave-h">Leave room {{ socket.liveRoomCode() }} before you host or join another.</p>
        }
        @if (createError()) {
          <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ createError() }}</p>
        }
      </section>

      <form class="card lobby__join" aria-labelledby="jh" (ngSubmit)="joinParty()" novalidate>
        <h2 class="card__title" id="jh">Join a party</h2>
        <p class="card__sub">Type the 4-character code from the host's screen.</p>
        <app-field label="Room code" [error]="joinError()">
          <input #joinCode fieldInput class="field__input--code" name="code" maxlength="4" autocapitalize="characters" autocomplete="off"
                 autocorrect="off" spellcheck="false" enterkeyhint="go" [disabled]="inParty()"
                 [ngModel]="roomCodeInput()" (ngModelChange)="roomCodeInput.set($event.toUpperCase())" />
        </app-field>
        <button type="submit" class="btn btn--block js-join" [busy]="busy() === 'join'" [disabled]="inParty()"><svg icon="arrow" />Join</button>
        <button type="button" class="btn btn--block js-scan" [disabled]="inParty()" (click)="scanToJoin()"><svg icon="qr" />Scan to join</button>
      </form>

      <app-install-app />

      @if (profile(); as p) {
        @if (p.gamesPlayed > 0) {
          <section class="card card--flat lobby__stats" aria-labelledby="gs">
            <div class="card__head">
              <h2 class="eyebrow" id="gs">Your games</h2>
              <button type="button" class="btn btn--ghost js-profile-card" (click)="openMyProfile()">Profile</button>
            </div>
            <app-game-stats [profile]="p" />
            <app-game-list [games]="p.games" [limit]="3" />
            <button type="button" class="btn btn--ghost btn--block js-leaderboard-card" (click)="openLeaderboard()">
              <svg icon="trophy" />See the leaderboard
            </button>
          </section>
        } @else {
          <section class="card card--flat">
            <div class="empty">
              <div class="empty__art" aria-hidden="true"><span></span><span></span><span></span></div>
              <h2 class="h3">No games yet</h2>
              <p class="muted sm">Host a party or join one with a code.<br />Your wins and history show up here.</p>
            </div>
          </section>
        }
      }

      @if (isAdminTier) {
        <section class="card lobby__admin" aria-labelledby="ah">
          <div class="card__head">
            <div>
              <p class="eyebrow">Admin</p>
              <h2 class="card__title" id="ah">Manage players</h2>
            </div>
            @if (!adding()) {
              <button type="button" class="btn btn--sm js-add" (click)="startAdd()"><svg icon="plus" />Add player</button>
            }
          </div>
          @if (adminError()) {
            <p class="notice notice--error" role="alert"><svg icon="alert" /><span>{{ adminError() }}</span></p>
          }
          @if (managedUsers().length) {
            <ul class="plist">
              @for (u of managedUsers(); track u.id; let i = $index) {
                <li class="prow" [class.prow--wrap]="resetUserId() === u.id">
                  <app-avatar [name]="u.displayName" [seat]="i" />
                  <div class="prow__t">
                    <span class="prow__n">{{ u.displayName }}
                      @if (u.role !== 'player') {<app-chip>{{ u.role === 'super_admin' ? 'Super admin' : 'Admin' }}</app-chip>}
                    </span>
                    <span class="prow__s">{{ resetUserId() === u.id ? 'Resetting password' : u.username }}</span>
                    @if (u.role === 'player' && resetUserId() !== u.id) {
                      <label class="switch prow__god"><span>God mode</span>
                        <input type="checkbox" role="switch" class="js-god-mode-toggle" [attr.aria-label]="'God mode for ' + u.displayName"
                               [checked]="!!u.godMode" [disabled]="!!adminBusy()" (change)="setGodMode(u, $event)" />
                      </label>
                    }
                  </div>
                  @if (u.role === 'player' && resetUserId() !== u.id) {
                    <button type="button" class="btn btn--sm" [disabled]="!!adminBusy()" (click)="openReset(u.id)">Reset password</button>
                    <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'Delete ' + u.displayName + '\\'s account'"
                            [disabled]="!!adminBusy()" (click)="deletePlayer(u)">
                      <svg icon="user-x" />
                    </button>
                  }
                  @if (resetUserId() === u.id) {
                    <form class="stack prow__form" (ngSubmit)="submitReset(u.id)" novalidate>
                      <app-field [label]="'New password for ' + u.displayName" [revealable]="true" [error]="resetError()"
                                 [count]="resetPassword() ? bytesLabel(resetPassword()) : ''">
                        <input fieldInput type="password" name="reset" autocomplete="new-password"
                               [ngModel]="resetPassword()" (ngModelChange)="resetPassword.set($event)" />
                        <app-password-rules fieldExtra [password]="resetPassword()" />
                      </app-field>
                      <div class="row">
                        <button type="submit" class="btn btn--primary btn--sm" [busy]="adminBusy() === 'reset'">Save password</button>
                        <button type="button" class="btn btn--ghost" (click)="cancelReset()">Cancel</button>
                      </div>
                    </form>
                  }
                </li>
              }
            </ul>
          } @else if (!adminError()) {
            <p class="sm muted">No player accounts yet. Add one to get started.</p>
          }
          @if (adding()) {
            <form class="stack lobby__add" aria-labelledby="add-h" (ngSubmit)="addPlayer()" novalidate>
              <h3 class="h3" id="add-h">Add a player</h3>
              <app-field label="Display name">
                <input fieldInput name="displayName" autocomplete="off" [(ngModel)]="newDisplayName" />
              </app-field>
              <app-field label="Username">
                <input fieldInput name="username" autocomplete="off" autocapitalize="none" spellcheck="false" [(ngModel)]="newUsername" />
              </app-field>
              <app-field label="Password" [revealable]="true" [error]="addError()" [count]="newPassword() ? bytesLabel(newPassword()) : ''">
                <input fieldInput type="password" name="password" autocomplete="new-password"
                       [ngModel]="newPassword()" (ngModelChange)="newPassword.set($event)" />
                <app-password-rules fieldExtra [password]="newPassword()" />
              </app-field>
              <div class="row">
                <button type="submit" class="btn btn--primary btn--sm" [busy]="adminBusy() === 'add'">Create account</button>
                <button type="button" class="btn btn--ghost" (click)="cancelAdd()">Cancel</button>
              </div>
            </form>
          }
        </section>
      }
    </main>
  `,
})
export class LobbyComponent implements OnInit {
  readonly auth = inject(AuthService);
  readonly socket = inject(SocketService);
  readonly theme = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly admin = inject(AdminService);
  private readonly profiles = inject(PlayerProfileService);
  private readonly profileApi = inject(ProfileService);
  /** Your avatar (undefined until loaded: the initials disc meanwhile). */
  readonly myAvatar = this.profileApi.myAvatar;
  private readonly flash = inject(FlashService);
  private readonly dialogs = inject(AppDialog);
  private readonly toasts = inject(ToastService);

  readonly minSeats = MIN_PLAYERS;
  readonly maxSeats = MAX_PLAYERS;
  readonly displayName = this.auth.user?.displayName ?? '';
  /** 'admin' and 'super_admin' both get player-management access. */
  readonly isAdminTier = this.auth.user?.role === 'admin' || this.auth.user?.role === 'super_admin';

  readonly seats = signal(DEFAULT_SEATS);
  readonly roomCodeInput = signal('');
  private readonly joinCodeInput = viewChild<ElementRef<HTMLInputElement>>('joinCode');
  /** Which lobby action is in flight, if any (one at a time). */
  readonly busy = signal<'create' | 'join' | 'practice' | null>(null);
  readonly createError = signal<string | null>(null);
  readonly joinError = signal<string | null>(null);
  readonly profile = signal<PlayerProfile | null>(null);

  readonly managedUsers = signal<ManagedUser[]>([]);
  readonly adminError = signal<string | null>(null);
  readonly adminBusy = signal<'add' | 'reset' | 'delete' | 'god' | null>(null);
  readonly adding = signal(false);
  newDisplayName = '';
  newUsername = '';
  readonly newPassword = signal('');
  readonly addError = signal<string | null>(null);
  readonly resetUserId = signal<string | null>(null);
  readonly resetPassword = signal('');
  readonly resetError = signal<string | null>(null);

  /** In a live party: you can only be in one at a time. */
  readonly inParty = computed(() => !!this.socket.liveRoomCode());

  /**
   * The room to offer a way back into: the party this account is live in,
   * or else a finished game it's still part of (to see results / play again).
   */
  readonly returnRoom = computed(() => {
    const live = this.socket.liveRoomCode();
    const state = this.socket.state();
    const me = state?.players.find((p) => p.userId === this.auth.user?.userId);
    if (live) {
      const s = state?.roomCode === live ? state : null;
      if (s?.status === 'in_progress') {
        return { code: live, title: `You're still in room ${live}`, detail: `Game in progress · ${s.players.length} players${isSpeed(s.settings) ? ' · Speed' : ''}`, action: 'Return to the game' };
      }
      if (s?.status === 'setup') {
        return {
          code: live,
          title: `You're still in room ${live}`,
          detail: `Getting ready · ${s.players.length} of ${s.maxPlayers} seats${isSpeed(s.settings) ? ' · Speed' : ''}`,
          action: 'Return to the room',
        };
      }
      return { code: live, title: `You're still in room ${live}`, detail: 'Your party is still going.', action: 'Return to the room' };
    }
    if (state?.status === 'finished' && me && !me.quit) {
      return {
        code: state.roomCode,
        title: `Your game in ${state.roomCode} finished`,
        detail: 'See the results or play another round.',
        action: 'See results',
      };
    }
    return null;
  });

  ngOnInit(): void {
    // E.g. a failed join from the room screen, which redirected here.
    const carried = this.flash.consume();
    if (carried) this.joinError.set(carried);
    this.socket.connect();
    void this.loadProfile();
    void this.profileApi.loadMine();
    if (this.isAdminTier) void this.refreshUsers();
  }

  /** Friends ranked by wins: its own lazily loaded page. */
  openLeaderboard(): void {
    void this.router.navigate(['/leaderboard']);
  }

  howToPlay(): void {
    openHowToPlay(this.dialogs);
  }

  stepSeats(delta: number): void {
    this.seats.set(Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, this.seats() + delta)));
  }

  bytesLabel(password: string): string {
    return `${passwordBytes(password)} / ${PASSWORD_MAX_BYTES} bytes`;
  }

  private async loadProfile(): Promise<void> {
    const username = this.auth.user?.username;
    if (!username) return;
    try {
      this.profile.set(await this.profiles.getProfile(username));
    } catch {
      // The stats card just stays hidden; the profile dialog shows its own error.
    }
  }

  /** Your profile page: avatar, stats, badges; account settings open from there. */
  openMyProfile(): void {
    void this.router.navigate(['/profile', 'me']);
  }

  openProfile(): void {
    const ref = this.dialogs.open<ProfileResult>(ProfileDialogComponent);
    ref.closed.subscribe((result) => {
      if (result === 'signout') this.logout();
    });
  }

  async createParty(): Promise<void> {
    if (this.busy() || this.inParty()) return;
    this.busy.set('create');
    this.createError.set(null);
    let ack;
    try {
      ack = await this.socket.createParty(this.seats());
    } finally {
      this.busy.set(null);
    }
    if (!ack.ok) {
      this.createError.set(ack.error ?? 'Could not create a party.');
      return;
    }
    this.router.navigate(['/room', ack['roomCode']]);
  }

  /** Bots on this device, no server: for no signal, or just to play alone. */
  playOffline(): void {
    void this.router.navigate(['/offline']);
  }

  /** A room of your own with one bot, at the level you pick. Nothing is recorded. */
  async practice(): Promise<void> {
    if (this.busy() || this.inParty()) return;
    const { pickBotLevel } = await import('../../components/bot-level/bot-level-dialog.component');
    const level = await pickBotLevel(this.dialogs, {
      heading: 'Practice vs bot',
      body: 'Play a game against a bot in a room of your own. Practice games are not saved to your history or stats.',
      confirmLabel: 'Start practice',
    });
    if (!level || this.busy() || this.inParty()) return;
    this.busy.set('practice');
    this.createError.set(null);
    let ack;
    try {
      ack = await this.socket.startPractice(level);
    } finally {
      this.busy.set(null);
    }
    if (!ack.ok) {
      this.createError.set(ack.error ?? 'Could not start a practice game.');
      return;
    }
    this.router.navigate(['/room', ack['roomCode']]);
  }

  async joinParty(): Promise<void> {
    if (this.busy() || this.inParty()) return;
    const code = this.roomCodeInput().trim().toUpperCase();
    if (!code) {
      this.joinError.set('Enter a room code.');
      return;
    }
    this.busy.set('join');
    this.joinError.set(null);
    let ack;
    try {
      ack = await this.socket.joinParty(code);
    } finally {
      this.busy.set(null);
    }
    if (!ack.ok) {
      this.joinError.set(ack.error ?? 'Could not join that room.');
      return;
    }
    this.router.navigate(['/room', code]);
  }

  /** "Scan to join": the scanner navigates on a good scan; "type instead" comes back to the code box. */
  async scanToJoin(): Promise<void> {
    const outcome = await openQrScanner(this.dialogs);
    if (outcome === 'type') this.joinCodeInput()?.nativeElement.focus();
    else if (outcome === 'unavailable') this.toasts.warn("Couldn't open the scanner", { detail: 'Type the room code instead.' });
  }

  /** Jumps back into the party this account is in, without re-entering a room code. */
  backToParty(): void {
    const room = this.returnRoom();
    if (room) this.router.navigate(['/room', room.code]);
  }

  logout(): void {
    this.profileApi.reset();
    this.socket.disconnect();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  private async refreshUsers(): Promise<void> {
    try {
      this.managedUsers.set(await this.admin.listUsers());
    } catch {
      this.adminError.set('Could not load player accounts.');
    }
  }

  startAdd(): void {
    this.cancelReset();
    this.adding.set(true);
  }

  cancelAdd(): void {
    this.adding.set(false);
    this.newDisplayName = '';
    this.newUsername = '';
    this.newPassword.set('');
    this.addError.set(null);
  }

  async addPlayer(): Promise<void> {
    if (this.adminBusy()) return;
    this.addError.set(null);
    const displayName = this.newDisplayName.trim();
    const username = this.newUsername.trim();
    const password = this.newPassword();
    if (!username || !password || !displayName) {
      this.addError.set('Fill in display name, username and password.');
      return;
    }
    const ruleError = newPasswordError(password);
    if (ruleError) {
      this.addError.set(ruleError);
      return;
    }
    this.adminBusy.set('add');
    try {
      await this.admin.createPlayer(username, password, displayName);
      this.cancelAdd();
      this.toasts.success(`Added ${displayName}`, { icon: 'check', detail: `They sign in as ${username}, then choose their own password.` });
      await this.refreshUsers();
    } catch (err) {
      this.addError.set(apiErrorMessage(err, 'Could not create account.'));
    } finally {
      this.adminBusy.set(null);
    }
  }

  /** Grants or revokes God mode for a player account (admin tiers only see this). */
  async setGodMode(user: ManagedUser, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const on = box.checked;
    if (this.adminBusy()) {
      box.checked = !on;
      return;
    }
    this.adminBusy.set('god');
    this.adminError.set(null);
    try {
      await this.admin.setGodMode(user.id, on);
      this.managedUsers.update((list) => list.map((u) => (u.id === user.id ? { ...u, godMode: on } : u)));
    } catch (err) {
      box.checked = !on;
      this.adminError.set(apiErrorMessage(err, 'Could not change God mode.'));
    } finally {
      this.adminBusy.set(null);
    }
  }

  async deletePlayer(user: ManagedUser): Promise<void> {
    if (this.adminBusy()) return;
    const ok = await this.dialogs.confirm({
      title: `Delete ${user.displayName}'s account?`,
      body: `${user.displayName} won't be able to sign in any more. Their past games stay in other players' history.`,
      confirmLabel: 'Delete account',
      icon: 'user-x',
      confirmIcon: 'user-x',
      destructive: true,
    });
    if (!ok) return;
    this.adminBusy.set('delete');
    this.adminError.set(null);
    try {
      await this.admin.deletePlayer(user.id);
      await this.refreshUsers();
    } catch (err) {
      this.adminError.set(apiErrorMessage(err, 'Could not delete account.'));
    } finally {
      this.adminBusy.set(null);
    }
  }

  openReset(userId: string): void {
    this.cancelAdd();
    this.resetUserId.set(userId);
    this.resetPassword.set('');
    this.resetError.set(null);
  }

  cancelReset(): void {
    this.resetUserId.set(null);
    this.resetPassword.set('');
    this.resetError.set(null);
  }

  async submitReset(userId: string): Promise<void> {
    if (this.adminBusy()) return;
    const ruleError = newPasswordError(this.resetPassword());
    if (ruleError) {
      this.resetError.set(ruleError);
      return;
    }
    this.adminBusy.set('reset');
    this.resetError.set(null);
    try {
      await this.admin.changePlayerPassword(userId, this.resetPassword());
      const name = this.managedUsers().find((u) => u.id === userId)?.displayName ?? 'the player';
      this.cancelReset();
      this.toasts.success('Password changed', { icon: 'key', detail: `Tell ${name} their new password. They choose their own at next sign-in.` });
    } catch (err) {
      this.resetError.set(apiErrorMessage(err, 'Could not change password.'));
    } finally {
      this.adminBusy.set(null);
    }
  }
}
