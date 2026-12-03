import { Component, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { DialogModule } from '@progress/kendo-angular-dialog';
import { ThemeService } from './core/theme.service';
import { SocketService } from './core/socket.service';
import { AuthService } from './core/auth.service';
import { SoundService } from './core/sound.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, ButtonsModule, DialogModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  theme = inject(ThemeService);
  sound = inject(SoundService);
  socket = inject(SocketService);
  private auth = inject(AuthService);
  private router = inject(Router);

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
    // fresh login, reconnect, reload on the lobby — jump straight into that
    // room instead of leaving the player stuck on the lobby unaware their
    // game is still running.
    effect(() => {
      const roomCode = this.socket.resumeRoomCode();
      if (!roomCode) return;
      this.socket.acknowledgeResume();
      if (!this.router.url.startsWith(`/room/${roomCode}`)) {
        this.router.navigate(['/room', roomCode]);
      }
    });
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

  acknowledgePartyClosed(): void {
    this.socket.acknowledgePartyClosed();
    this.router.navigate(['/lobby']);
  }

  acknowledgeKickedFromParty(): void {
    this.socket.acknowledgeKickedFromParty();
    this.router.navigate(['/lobby']);
  }
}
