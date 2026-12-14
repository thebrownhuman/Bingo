import { Routes } from '@angular/router';
import { GameTransport } from '../core/game-transport';
import { LanGuestTransport } from '../lan/lan-guest.transport';
import { LanHostTransport } from '../lan/lan-host.transport';
import { LocalGameTransport } from './local-game.transport';

/**
 * `/offline`: games run on this device, no server and no account
 * (docs/offline-play.md §2.5, §3). The whole engine comes in with this chunk.
 * The game room is the same page as online; under these routes it talks to
 * this phone's engine (bots, or a hotspot game it hosts) instead of the
 * socket, and under `/offline/join` to the host's phone over the Wi-Fi.
 *
 * One transport runs the engine for bots and hosted games alike: the engine
 * has one set of listeners, and this route's injector lives as long as the app.
 */
export const OFFLINE_ROUTES: Routes = [
  {
    path: '',
    providers: [
      LanHostTransport,
      { provide: LocalGameTransport, useExisting: LanHostTransport },
      { provide: GameTransport, useExisting: LanHostTransport },
    ],
    children: [
      {
        path: '',
        loadComponent: () => import('./offline-home.component').then((m) => m.OfflineHomeComponent),
      },
      {
        path: 'room/:code',
        loadComponent: () => import('../pages/game-room/game-room.component').then((m) => m.GameRoomComponent),
      },
      {
        path: 'host',
        loadComponent: () => import('../lan/lan-host.component').then((m) => m.LanHostComponent),
      },
      {
        path: 'join',
        providers: [LanGuestTransport, { provide: GameTransport, useExisting: LanGuestTransport }],
        children: [
          {
            path: '',
            loadComponent: () => import('../lan/lan-join.component').then((m) => m.LanJoinComponent),
          },
          {
            path: 'room/:code',
            loadComponent: () => import('../pages/game-room/game-room.component').then((m) => m.GameRoomComponent),
          },
        ],
      },
    ],
  },
];
