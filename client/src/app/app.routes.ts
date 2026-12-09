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
  {
    path: 'room/:code',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/game-room/game-room.component').then((m) => m.GameRoomComponent),
  },
  // Invite link / QR target: `/bingo/join/7K4P`. Signed-out visitors keep it
  // through login as `?redirect=/join/7K4P`; joinGuard then sends them on to
  // the room, whose page joins the party.
  { path: 'join/:code', canActivate: [authGuard, joinGuard], children: [] },
  { path: '**', redirectTo: 'login' },
];
