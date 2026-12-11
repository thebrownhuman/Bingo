import { DialogRef } from '@angular/cdk/dialog';
import { Component, effect, inject, untracked } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';
import { CHANGE_PASSWORD_PATH } from './core/auth.guard';
import { FlashService } from './core/flash.service';
import { GUEST_PASS_ENDED_MESSAGE, SESSION_EXPIRED_MESSAGE } from './core/socket-utils';
import {
  ConflictChoice,
  guestRemovalMessage,
  PartyRemovedDialogComponent,
  RemovalChoice,
  SessionConflictDialogComponent,
  SessionRevokedDialogComponent,
} from './core/session-dialogs.component';
import { AppDialog } from './ui/app-dialog.service';
import { ToastHostComponent } from './ui/toast-host.component';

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

  private conflictRef: DialogRef<ConflictChoice> | null = null;
  private revokedRef: DialogRef<void> | null = null;
  private removedRef: DialogRef<RemovalChoice> | null = null;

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
        // A guest's pass ends with the room they were in: say why on its join screen.
        if (this.auth.isGuest) {
          this.endGuestSession(guestRemovalMessage(removal));
          return;
        }
        if (this.router.url.startsWith('/room')) this.router.navigate(['/lobby']);
        const ref = this.dialogs.open<RemovalChoice>(PartyRemovedDialogComponent, { data: removal });
        this.removedRef = ref;
        ref.closed.subscribe((choice) => {
          if (this.removedRef === ref) this.removedRef = null;
          // Only acknowledge the removal this dialog was about, not a newer one.
          if (this.socket.removed() === removal) this.socket.acknowledgeRemoved();
          if (choice === 'rejoin' && removal.roomCode) this.router.navigate(['/room', removal.roomCode]);
        });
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
        if (this.conflictRef) return;
        const ref = this.dialogs.open<ConflictChoice>(SessionConflictDialogComponent, {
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

    // This session was signed out because the account logged in elsewhere.
    effect(() => {
      if (!this.socket.sessionKicked()) return;
      untracked(() => {
        if (this.revokedRef) return;
        const ref = this.dialogs.open<void>(SessionRevokedDialogComponent, { disableClose: true });
        this.revokedRef = ref;
        ref.closed.subscribe(() => {
          this.revokedRef = null;
          this.acknowledgeSessionKicked();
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
