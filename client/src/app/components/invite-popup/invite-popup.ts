import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, EffectRef, Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { joinPath, parseJoinCode } from '../../core/invite';
import { SocketService } from '../../core/socket.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { AvatarComponent } from '../../ui/avatar.component';
import { PublicAvatar } from '../../core/avatars';
import { TPipe } from '../../i18n/t.pipe';

/** An `invite:received` from a host who pressed "Invite everyone online". */
export interface OnlineInvite {
  roomCode: string;
  fromName: string;
  /** Server epoch ms. */
  expiresAt: number;
  /** Server epoch ms when sent, so the time left doesn't depend on this device's clock. */
  serverNow?: number;
  /** The host's avatar, when they picked one. */
  fromAvatar?: PublicAvatar | null;
}

/** A well-formed avatar from the payload, else null (the avatar component checks the values themselves). */
export function parseAvatar(raw: unknown): PublicAvatar | null {
  if (!raw || typeof raw !== 'object') return null;
  const { emoji, color, photoUrl } = raw as Record<string, unknown>;
  if (typeof emoji !== 'string' || typeof color !== 'string' || emoji.length > 16 || color.length > 16) return null;
  return { emoji, color, photoUrl: typeof photoUrl === 'string' ? photoUrl : null };
}

/** The longest an invite is shown, whatever the clocks say. */
export const MAX_INVITE_MS = 60_000;
const MAX_NAME_LENGTH = 40;

/** The server's payload, checked; null when it isn't a usable invite. */
export function parseInvite(raw: unknown): OnlineInvite | null {
  if (!raw || typeof raw !== 'object') return null;
  const { roomCode, fromName, expiresAt, serverNow, fromAvatar } = raw as Record<string, unknown>;
  const code = parseJoinCode(typeof roomCode === 'string' ? roomCode : null);
  if (!code || typeof fromName !== 'string' || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
  const name = fromName.trim().slice(0, MAX_NAME_LENGTH);
  if (!name) return null;
  const invite: OnlineInvite = { roomCode: code, fromName: name, expiresAt };
  if (typeof serverNow === 'number' && Number.isFinite(serverNow)) invite.serverNow = serverNow;
  const avatar = parseAvatar(fromAvatar);
  if (avatar) invite.fromAvatar = avatar;
  return invite;
}

/** The pop-up itself: "<name> invites you to join room AB12", Join or Not now (Esc). */
@Component({
  selector: 'app-invite-popup',
  imports: [TPipe, AvatarComponent, DialogShellComponent, IconComponent],
  styles: `.invite__av{display:flex;margin:0 auto var(--s-2)}`,
  template: `
    <app-dialog-shell center [heading]="'ip.title' | t" icon="users">
      @if (data.fromAvatar) {
        <app-avatar class="invite__av" size="md" [name]="data.fromName" [avatar]="data.fromAvatar" />
      }
      {{ 'ip.body' | t: { name: data.fromName, code: data.roomCode } }}
      <button dialogAction type="button" class="btn js-cancel" (click)="ref.close(false)">{{ 'ip.notNow' | t }}</button>
      <button dialogAction type="button" class="btn btn--primary js-invite-join" (click)="ref.close(true)"><svg icon="arrow"></svg>{{ 'ip.join' | t }}</button>
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InvitePopupComponent {
  protected readonly data = inject<OnlineInvite>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
}

/**
 * Shows invites one at a time: a newer one replaces the one on screen, and
 * each closes by itself when it expires. Not shown while you play a game in
 * progress or are already in that room, and closed as soon as either becomes
 * true (or a signed-in-elsewhere / signed-out dialog comes up) while it's on
 * screen. Join opens the room's join link, so the usual join flow (and its
 * checks) does the rest.
 */
@Injectable({ providedIn: 'root' })
export class InvitePopupService {
  private readonly dialogs = inject(AppDialog);
  private readonly router = inject(Router);
  private readonly socket = inject(SocketService);
  private readonly auth = inject(AuthService);
  private readonly injector = inject(Injector);

  /** The current route, as a signal, so an open invite notices navigation into its room. */
  private readonly url = signal(this.router.url);

  private current: { ref: DialogRef<boolean, InvitePopupComponent>; timer: ReturnType<typeof setTimeout>; watch: EffectRef } | null = null;

  constructor() {
    this.router.events.subscribe((e) => {
      if (e instanceof NavigationEnd) this.url.set(e.urlAfterRedirects);
    });
  }

  present(raw: unknown): void {
    const invite = parseInvite(raw);
    if (!invite) return;
    if (this.suppressed(invite)) {
      // Whatever made this one unwelcome (a game, a conflict) holds for the one on screen too.
      this.dismiss();
      return;
    }
    const shownFor = Math.min(MAX_INVITE_MS, this.timeLeft(invite));
    if (shownFor <= 0) return;

    this.dismiss();
    const ref = this.dialogs.open<boolean, OnlineInvite, InvitePopupComponent>(InvitePopupComponent, { data: invite, destructive: true });
    const timer = setTimeout(() => ref.close(), shownFor);
    // Close it as soon as it stops making sense: a game starts, you reach that room, another dialog takes over.
    const watch = effect(
      () => {
        if (this.suppressed(invite)) untracked(() => ref.close());
      },
      { injector: this.injector },
    );
    this.current = { ref, timer, watch };
    ref.closed.subscribe((join) => {
      clearTimeout(timer);
      watch.destroy();
      if (this.current?.ref === ref) this.current = null;
      if (join === true) void this.router.navigateByUrl(joinPath(invite.roomCode));
    });
  }

  /** Closes the invite on screen, if any (as Not now). */
  dismiss(): void {
    this.current?.ref.close();
  }

  /**
   * How long the invite has left, counted from now (its arrival). With the
   * server's send time this ignores the device clock, which on a phone can be
   * minutes off; otherwise it falls back to the measured clock offset.
   */
  private timeLeft(invite: OnlineInvite): number {
    if (invite.serverNow !== undefined) return invite.expiresAt - invite.serverNow;
    return invite.expiresAt - (this.socket.clockOffset() ?? 0) - Date.now();
  }

  private suppressed(invite: OnlineInvite): boolean {
    if (this.auth.isGuest) return true;
    // Never on top of "signed in elsewhere" or "signed out": those come first.
    if (this.socket.sessionConflict() || this.socket.sessionKicked()) return true;
    const code = invite.roomCode;
    if (this.socket.liveRoomCode()?.toUpperCase() === code) return true;
    if (this.url().toUpperCase().startsWith(`/ROOM/${code}`)) return true;
    const state = this.socket.state();
    if (!state) return false;
    if (state.roomCode.toUpperCase() === code) return true;
    const me = state.players.find((p) => p.userId === this.auth.user?.userId);
    return state.status === 'in_progress' && !!me && !me.quit;
  }
}
