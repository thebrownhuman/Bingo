import { Routes } from '@angular/router';
import { authGuard, guestGuard, joinGuard, passwordChangeGuard } from './core/auth.guard';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'lobby' },
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  // Forced password change after a seed, admin create or admin reset: the
  // only screen such a session can reach (authGuard and guestGuard send it here).
  {
    path: 'change-password',
    canActivate: [passwordChangeGuard],
    loadComponent: () =>
      import('./pages/change-password/change-password.component').then((m) => m.ChangePasswordComponent),
  },
  {
    path: 'lobby',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/lobby/lobby.component').then((m) => m.LobbyComponent),
  },
  // Friends leaderboard, from the lobby and a finished room's menu. Its own
  // chunk: the initial bundle has almost no room left under its budget.
  {
    path: 'leaderboard',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/leaderboard/leaderboard.component').then((m) => m.LeaderboardComponent),
  },
  // Player profiles (`me` for your own): signed-in accounts only.
  {
    path: 'profile/:userId',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/profile/profile.component').then((m) => m.ProfileComponent),
  },
  {
    path: 'room/:code',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/game-room/game-room.component').then((m) => m.GameRoomComponent),
  },
  // Invite link / QR target: `/bingo/join/7K4P`. Signed in, joinGuard sends
  // you on to the room, whose page joins the party. Signed out, this screen
  // offers sign-in (keeping `?redirect=/join/7K4P`) or joining as a guest:
  // the only way in without an account.
  {
    path: 'join/:code',
    canActivate: [joinGuard],
    loadComponent: () => import('./pages/guest-join/guest-join.component').then((m) => m.GuestJoinComponent),
  },
  // TV mode: a big screen that follows one room, read only. No account and
  // no guard: the TV pairs through the host's "Show on TV".
  {
    path: 'tv',
    loadComponent: () => import('./pages/tv/tv.component').then((m) => m.TvComponent),
  },
  // The TV's QR scanned with the phone's own camera: on to the room you're in,
  // which pairs the TV if you host it.
  {
    path: 'tv/pair/:code',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/tv/tv-pair-landing.component').then((m) => m.TvPairLandingComponent),
  },
  // Hidden lab: phones playing over one Wi-Fi or hotspot with no internet
  // (WebRTC, QR handshake). Linked from nowhere; needs no account.
  {
    path: 'lab/lan',
    loadComponent: () => import('./lab/lan/lan-lab.component').then((m) => m.LanLabComponent),
  },
  // Today's daily challenge as a guest (signed out): a name, then the room.
  {
    path: 'daily',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/daily-guest/daily-guest.component').then((m) => m.DailyGuestComponent),
  },
  // Bots on this device: no server, no account, works with no network (docs/offline-play.md §2.5).
  {
    path: 'offline',
    loadChildren: () => import('./offline/offline.routes').then((m) => m.OFFLINE_ROUTES),
  },
  { path: '**', redirectTo: 'login' },
];
