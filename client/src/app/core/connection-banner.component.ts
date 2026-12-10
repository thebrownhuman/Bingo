import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { IconComponent } from '../ui/icon.component';
import { NetworkService } from './network.service';
import { SocketService } from './socket.service';

/**
 * Strip under the top bar while the device is offline ("You're offline")
 * or the socket is down and retrying ("Reconnecting…"). Each page places it
 * right after its own top bar.
 */
@Component({
  selector: 'app-connection-banner',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!network.online()) {
      <div class="banner" role="status">
        <svg icon="wifi-off"></svg>
        <span>You're offline.@if (inGame()) {<small>{{ boardSafe }}</small>} @else {<small>We'll reconnect when you're back online.</small>}</span>
      </div>
    } @else if (socket.reconnecting()) {
      <div class="banner" role="status">
        <span class="spin" aria-hidden="true"></span>
        <span>Reconnecting…@if (inGame()) {<small>{{ boardSafe }}</small>}</span>
      </div>
    }
  `,
  host: { style: 'display:contents' },
})
export class ConnectionBannerComponent {
  readonly socket = inject(SocketService);
  readonly network = inject(NetworkService);
  /** In a game in progress: reassure that the board is kept and turns get auto-called. */
  readonly inGame = input(false);
  protected readonly boardSafe = "Your board is safe. If your turn comes up, we'll call a number for you.";
}
