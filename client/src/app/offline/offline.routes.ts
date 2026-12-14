import { Routes } from '@angular/router';
import { GameTransport } from '../core/game-transport';
import { LocalGameTransport } from './local-game.transport';

/**
 * `/offline`: games against bots run in this tab, no server and no account
 * (docs/offline-play.md §2.5). The whole engine comes in with this chunk. The
 * game room is the same page as online; under these routes it talks to
 * `LocalGameTransport` instead of the socket.
 */
export const OFFLINE_ROUTES: Routes = [
  {
    path: '',
    providers: [LocalGameTransport, { provide: GameTransport, useExisting: LocalGameTransport }],
    children: [
      {
        path: '',
        loadComponent: () => import('./offline-home.component').then((m) => m.OfflineHomeComponent),
      },
      {
        path: 'room/:code',
        loadComponent: () => import('../pages/game-room/game-room.component').then((m) => m.GameRoomComponent),
      },
    ],
  },
];
