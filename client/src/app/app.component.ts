import { DialogRef } from '@angular/cdk/dialog';
import { Component, Injector, PendingTasks, effect, inject, untracked } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';
import { CHANGE_PASSWORD_PATH } from './core/auth.guard';
import { FlashService } from './core/flash.service';
import { GUEST_PASS_ENDED_MESSAGE, SESSION_EXPIRED_MESSAGE } from './core/socket-utils';
import type { ConflictChoice, RemovalChoice } from './core/session-dialogs.component';
import { AppDialog } from './ui/app-dialog.service';
import { ToastHostComponent } from './ui/toast-host.component';
import { ToastService } from './ui/toast.service';
import { I18nService } from './i18n/i18n.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, ToastHostComponent],
  templateUrl: './app.component.html',
})
export class AppComponent {
  readonly socket = inject(SocketService);
  private auth = inject(AuthService);
  private router = inject(Router);
  private flash = inject(FlashService);
  private dialogs = inject(AppDialog);
  private pendingTasks = inject(PendingTasks);
  private toasts = inject(ToastService);
  private i18n = inject(I18nService);
  private injector = inject(Injector);

  private conflictRef: DialogRef<ConflictChoice> | null = null;
  private revokedRef: DialogRef<void> | null = null;
  private removedRef: DialogRef<RemovalChoice> | null = null;
  /** A conflict or signed-out dialog is on its way (its code is still loading). */
  private conflictOpening = false;
  private revokedOpening = false;

  constructor() {
    // If we're still a live participant in a party that hasn't finished —
    // fresh login or reload — jump straight into that room instead of leaving
    // the player stuck on the lobby unaware their game is still running.
    // SocketService only raises `resumeRoomCode` for the first connect of a
    // socket, never on reconnects, so this never drags a user back into a
    // room they stepped out of.
    effect(() => {
      const roomCode = this.socket.resumeRoomCode();
      if (!roomCode) return;
      untracked(() => {
        this.socket.acknowledgeResume();
        if (!this.router.url.startsWith(`/room/${roomCode}`)) {
          this.router.navigate(['/room', roomCode]);
        }
      });
    });

    // Removed from a party: get off that room's screen right away, then say why.
    effect(() => {
      const removal = this.socket.removed();
      untracked(() => {
        this.removedRef?.close();
        this.removedRef = null;
        if (!removal) return;
        const guest = this.auth.isGuest;
        if (!guest && this.router.url.startsWith('/room')) this.router.navigate(['/lobby']);
        this.withSessionDialogs((m) => {
          // A newer removal (or its acknowledgement) took over while the dialog code loaded.
          if (this.socket.removed() !== removal) return;
          // A guest's pass ends with the room they were in: say why on its join screen.
          if (guest) {
            this.endGuestSession(m.guestRemovalMessage(removal, this.i18n.lang()));
            return;
          }
          // The host closed the party: nothing to rejoin, so a toast in the lobby says it.
          if (m.toastRemoval(removal, this.toasts, this.i18n.lang())) {
            this.socket.acknowledgeRemoved();
            return;
          }
          const ref = this.dialogs.open<RemovalChoice>(m.PartyRemovedDialogComponent, { data: removal });
          this.removedRef = ref;
          ref.closed.subscribe((choice) => {
            if (this.removedRef === ref) this.removedRef = null;
            // Only acknowledge the removal this dialog was about, not a newer one.
            if (this.socket.removed() === removal) this.socket.acknowledgeRemoved();
            if (choice === 'rejoin' && removal.roomCode) this.router.navigate(['/room', removal.roomCode]);
          });
        });
      });
    });

    // A host invited everyone online: the pop-up and its rules load on first use.
    effect(() => {
      const invite = this.socket.invite();
      if (!invite) return;
      untracked(() => {
        import('./components/invite-popup/invite-popup')
          .then((m) => this.injector.get(m.InvitePopupService).present(invite))
          .catch(() => undefined);
      });
    });

    // Another session holds this account: ask, and keep asking until the
    // server says we're the active one (`session:ready` clears the flag).
    effect(() => {
      const conflict = this.socket.sessionConflict();
      untracked(() => {
        if (!conflict) {
          this.conflictRef?.close();
          this.conflictRef = null;
          return;
        }
        if (this.conflictRef || this.conflictOpening) return;
        this.conflictOpening = true;
        this.withSessionDialogs((m) => {
          this.conflictOpening = false;
          if (!this.socket.sessionConflict() || this.conflictRef) return;
          const ref = this.dialogs.open<ConflictChoice>(m.SessionConflictDialogComponent, {
            data: () => this.socket.takeOverSession(),
            disableClose: true,
          });
          this.conflictRef = ref;
          ref.closed.subscribe((choice) => {
            if (this.conflictRef === ref) this.conflictRef = null;
            if (choice === 'decline') this.declineTakeover();
          });
        });
      });
    });

    // This session was signed out because the account logged in elsewhere.
    effect(() => {
      if (!this.socket.sessionKicked()) return;
      untracked(() => {
        if (this.revokedRef || this.revokedOpening) return;
        this.revokedOpening = true;
        this.withSessionDialogs((m) => {
          this.revokedOpening = false;
          if (!this.socket.sessionKicked() || this.revokedRef) return;
          const ref = this.dialogs.open<void>(m.SessionRevokedDialogComponent, { disableClose: true });
          this.revokedRef = ref;
          ref.closed.subscribe(() => {
            this.revokedRef = null;
            this.acknowledgeSessionKicked();
          });
        });
      });
    });

    // The server refused our token (expired, invalid, revoked).
    effect(() => {
      if (!this.socket.authRejected()) return;
      untracked(() => {
        this.socket.acknowledgeAuthRejected();
        this.signOut(SESSION_EXPIRED_MESSAGE);
      });
    });

    // The server wants a new password first (a REST 403 or a refused
    // socket): stay signed in, but only on the change screen.
    effect(() => {
      if (!this.socket.passwordChangeRequired()) return;
      untracked(() => {
        this.socket.acknowledgePasswordChangeRequired();
        this.socket.disconnect();
        this.auth.markPasswordChangeRequired();
        this.dialogs.closeAll();
        if (!this.router.url.startsWith(CHANGE_PASSWORD_PATH)) this.router.navigateByUrl(CHANGE_PASSWORD_PATH);
      });
    });
  }

  /**
   * The session dialogs load on first use: they are rare, and keeping them
   * out of the first download keeps the initial bundle under budget. Pending
   * so the app is not "stable" while one is on its way.
   */
  private withSessionDialogs(use: (dialogs: typeof import('./core/session-dialogs.component')) => void): void {
    const done = this.pendingTasks.add();
    import('./core/session-dialogs.component').then(use).finally(done);
  }

  private declineTakeover(): void {
    this.signOut();
  }

  private acknowledgeSessionKicked(): void {
    this.signOut();
  }

  private signOut(flash?: string): void {
    if (this.auth.isGuest) {
      this.endGuestSession(flash === SESSION_EXPIRED_MESSAGE ? GUEST_PASS_ENDED_MESSAGE : flash);
      return;
    }
    this.socket.disconnect();
    this.auth.logout();
    this.dialogs.closeAll();
    if (flash) this.flash.set(flash);
    this.router.navigate(['/login']);
  }

  /** Drops a guest pass and goes to its room's join screen (sign in, or join again). */
  private endGuestSession(flash?: string): void {
    const roomCode = this.auth.guestRoomCode;
    this.socket.disconnect();
    this.auth.logout();
    this.dialogs.closeAll();
    if (flash) this.flash.set(flash);
    this.router.navigate(roomCode ? ['/join', roomCode] : ['/login']);
  }
}
