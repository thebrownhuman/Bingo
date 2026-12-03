import { Component, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { DialogModule } from '@progress/kendo-angular-dialog';
import { ThemeService } from './core/theme.service';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';
import { SoundService } from './core/sound.service';
import { FlashService } from './core/flash.service';
import { ConnectionBannerComponent } from './core/connection-banner.component';
import { SESSION_EXPIRED_MESSAGE } from './core/socket-utils';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, ButtonsModule, DialogModule, ConnectionBannerComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  theme = inject(ThemeService);
  sound = inject(SoundService);
  socket = inject(SocketService);
  private auth = inject(AuthService);
  private router = inject(Router);
  private flash = inject(FlashService);

  /** The theme toggle only makes sense on the home screen — hide it once you're in a party/room. */
  isLobbyRoute = signal(this.router.url.startsWith('/lobby'));
  /** Sounds only play in a room, so the mute toggle shows there as well as beside the theme toggle in the lobby. */
  isRoomRoute = signal(this.router.url.startsWith('/room'));

  constructor() {
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.isLobbyRoute.set(this.router.url.startsWith('/lobby'));
      this.isRoomRoute.set(this.router.url.startsWith('/room'));
    });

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
    }, { allowSignalWrites: true });

    // Removed from a party: get off that room's screen right away; the
    // dialog below says why.
    effect(() => {
      const removal = this.socket.removed();
      if (!removal) return;
      untracked(() => {
        if (this.router.url.startsWith('/room')) this.router.navigate(['/lobby']);
      });
    }, { allowSignalWrites: true });

    // The server refused our token (expired, invalid, revoked).
    effect(() => {
      if (!this.socket.authRejected()) return;
      untracked(() => {
        this.socket.acknowledgeAuthRejected();
        this.socket.disconnect();
        this.auth.logout();
        this.flash.set(SESSION_EXPIRED_MESSAGE);
        this.router.navigate(['/login']);
      });
    }, { allowSignalWrites: true });
  }

  declineTakeover(): void {
    this.socket.disconnect();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  takeOverSession(): void {
    this.socket.takeOverSession();
  }

  acknowledgeSessionKicked(): void {
    this.socket.disconnect();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  acknowledgeRemoved(): void {
    this.socket.acknowledgeRemoved();
    if (this.router.url.startsWith('/room')) this.router.navigate(['/lobby']);
  }
}
